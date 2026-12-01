import type { IncomingMessage } from "../discord/messages.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { conversationId, resolveConversation } from "../settings/resolve.ts";
import type { Place, ResolvedConversation } from "../settings/resolve.ts";
import type { Settings } from "../settings/load.ts";

export type InputBridgeOptions = {
  api: Api;
  idPrefix: string;
  // 発言のたびに引く。reload で差し替えた設定を、次の発言から効かせるため。
  conversations: () => Settings["conversations"];
  logger: Logger;
  // server への要求 1 回ごとの打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

// server が応答しないとき、直列キューが undici の既定 (300 秒) まで止まらないようにする打ち切り時間。
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

// 失敗した応答から server の detail を取り出す。本文が JSON でなくても落ちない。
async function readDetail(response: {
  json(): Promise<unknown>;
}): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "detail" in body) {
      const { detail } = body;
      return typeof detail === "string" ? detail : undefined;
    }
  } catch {
    // 本文が無い、または JSON でない。detail 無しとして扱う。
  }
  return undefined;
}

type ConversationConfig = {
  model: string;
  effort: string;
  systemPrompt?: string;
};

// PUT の config を作る。trigger は server に送らない。systemPrompt が無ければキーごと省く。
function conversationConfig(
  resolved: ResolvedConversation,
): ConversationConfig {
  const config: ConversationConfig = {
    model: resolved.model,
    effort: resolved.effort,
  };
  if (resolved.systemPrompt !== undefined) {
    config.systemPrompt = resolved.systemPrompt;
  }
  return config;
}

export type ResetOutcome =
  // existed: DELETE が 204 なら true、404 なら false。
  | { kind: "done"; existed: boolean }
  // status が無いのは通信の失敗・打ち切り。
  | { kind: "delete-failed"; status?: number }
  | { kind: "recreate-failed"; existed: boolean; status?: number };

export type InputBridge = {
  send(message: IncomingMessage): Promise<void>;
  // reject しない。
  reset(place: Place): Promise<ResetOutcome>;
};

// 発言を会話への入力として server へ送る。会話の作り直し (reset) も同じ直列キューに通す。
export function createInputBridge(options: InputBridgeOptions): InputBridge {
  const { api, idPrefix, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 送信と reset は 1 本の直列キューに通す。PUT と POST が発言の間で入れ違うと、server に届く順が発言の順と変わる。
  // 利用者は 1 人なので、会話ごとには分けない。
  let queue: Promise<void> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    // task が reject してもキューを止めない。
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // 同じ内容の PUT は何も変えない。発言のたびに打つ。
  const putConversation = (id: string, config: ConversationConfig) =>
    api.conversations[":id"].$put(
      {
        param: { id },
        json: { config },
      },
      { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
    );

  const deliver = async (
    id: string,
    config: ConversationConfig,
    text: string,
    messageId: string,
  ): Promise<void> => {
    try {
      const put = await putConversation(id, config);
      if (put.status !== 200 && put.status !== 201) {
        logger.error("会話の作成に失敗した。", {
          "todaimori.conversation.id": id,
          "todaimori.discord.message.id": messageId,
          "http.response.status_code": put.status,
          "todaimori.failure.detail": await readDetail(put),
        });
        return;
      }

      const post = await api.conversations[":id"].inputs.$post(
        {
          param: { id },
          json: { text },
        },
        { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
      );
      if (post.status !== 202) {
        logger.error("入力の送信に失敗した。", {
          "todaimori.conversation.id": id,
          "todaimori.discord.message.id": messageId,
          "http.response.status_code": post.status,
          "todaimori.failure.detail": await readDetail(post),
        });
      }
    } catch (error) {
      logger.error("server への送信に失敗した。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        err: error,
      });
    }
  };

  const send = async (message: IncomingMessage): Promise<void> => {
    const { place, messageId, text, mentioned } = message;
    const resolved = resolveConversation(conversations(), place);
    if (resolved.trigger === "mention" && !mentioned) {
      return;
    }

    const id = conversationId(idPrefix, place);
    if (text === "") {
      logger.info("本文が空なので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
      });
      return;
    }

    // 本文と system_prompt は debug でだけ載せる。
    logger.debug("入力を送る。", {
      "todaimori.conversation.id": id,
      "todaimori.discord.message.id": messageId,
      "todaimori.message.text": text,
      "todaimori.conversation.system_prompt": resolved.systemPrompt,
    });
    logger.info("入力を送る。", {
      "todaimori.conversation.id": id,
      "todaimori.discord.message.id": messageId,
      "todaimori.message.text_length": text.length,
    });

    const config = conversationConfig(resolved);
    await enqueue(() => deliver(id, config, text, messageId));
  };

  // 実行を止め、会話を消して、いまの設定で作り直す。thread は親 channel の thread 用の設定で作る。
  const reset = async (place: Place): Promise<ResetOutcome> => {
    const id = conversationId(idPrefix, place);
    const config = conversationConfig(
      resolveConversation(conversations(), place),
    );
    return enqueue(async (): Promise<ResetOutcome> => {
      // 実行を止めると server が conversation.idle を流し、入力中の表示と状態が片付く。
      // stop の結果は reset の成否に数えず、失敗しても DELETE へ進む。
      try {
        const stop = await api.conversations[":id"].stop.$post(
          { param: { id } },
          { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
        );
        if (stop.status !== 204 && stop.status !== 404) {
          logger.warn("reset の前の停止に失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": stop.status,
            "todaimori.failure.detail": await readDetail(stop),
          });
        }
      } catch (error) {
        logger.warn("reset の前の停止に失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
      }

      let existed: boolean;
      try {
        const deleted = await api.conversations[":id"].$delete(
          { param: { id } },
          { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
        );
        if (deleted.status !== 204 && deleted.status !== 404) {
          logger.error("会話の削除に失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": deleted.status,
            "todaimori.failure.detail": await readDetail(deleted),
          });
          return { kind: "delete-failed", status: deleted.status };
        }
        existed = deleted.status === 204;
      } catch (error) {
        logger.error("会話の削除に失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
        return { kind: "delete-failed" };
      }

      try {
        const put = await putConversation(id, config);
        if (put.status !== 200 && put.status !== 201) {
          logger.error("会話の作り直しに失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": put.status,
            "todaimori.failure.detail": await readDetail(put),
          });
          return { kind: "recreate-failed", existed, status: put.status };
        }
        logger.info("会話を作り直した。", {
          "todaimori.conversation.id": id,
        });
        return { kind: "done", existed };
      } catch (error) {
        logger.error("会話の作り直しに失敗した。", {
          "todaimori.conversation.id": id,
          err: error,
        });
        return { kind: "recreate-failed", existed };
      }
    });
  };

  return { send, reset };
}
