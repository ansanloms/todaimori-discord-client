import { prepareFiles } from "./files.ts";
import type { DroppedAttachment } from "./files.ts";
import type {
  IncomingAttachment,
  IncomingMessage,
} from "../discord/messages.ts";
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
  // 添付の取得に使う。省くと globalThis.fetch。
  fetch?: typeof fetch;
};

// 本文が空で添付だけの発言に補う本文。server は空の text を受け付けない。
const ATTACHMENT_ONLY_TEXT = "(本文なし。添付ファイルだけの発言。)";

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

// 本文に、送れなかった添付の注記を足す。本文が空なら定型文を本文にする。
function composeText(text: string, dropped: DroppedAttachment[]): string {
  let result = text === "" ? ATTACHMENT_ONLY_TEXT : text;
  if (dropped.length > 0) {
    const lines = dropped.map(
      (d) => `- ${d.name} (${d.contentType ?? "種別不明"}): ${d.reason}`,
    );
    result += `\n\n[次の添付ファイルは送れなかった]\n${lines.join("\n")}`;
  }
  return result;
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
  // 実行を止める。status を返す。通信の失敗・打ち切りは reject する。直列キューを通さない。
  stop(id: string): Promise<number>;
};

// 発言を会話への入力として server へ送る。会話の作り直し (reset) も同じ直列キューに通す。stop は通さない。
export function createInputBridge(options: InputBridgeOptions): InputBridge {
  const { api, idPrefix, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchFn = options.fetch ?? globalThis.fetch;

  // 送信と reset は 1 本の直列キューに通す。PUT と POST が発言の間で入れ違うと、server に届く順が発言の順と変わる。
  // 利用者は 1 人なので、会話ごとには分けない。
  // stop は通さない。送信を追い越して届く。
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

  // 実行を止める要求。reset の前の停止と stop が共有する。
  const postStop = (id: string) =>
    api.conversations[":id"].stop.$post(
      { param: { id } },
      { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
    );

  const deliver = async (
    id: string,
    config: ConversationConfig,
    rawText: string,
    attachments: IncomingAttachment[],
    messageId: string,
    decision: Pick<ResolvedConversation, "trigger" | "source">,
  ): Promise<void> => {
    try {
      // 添付の取得と縮小もキューの中で行う。重い発言を、後の発言が追い越さないようにする。
      const { files, dropped } = await prepareFiles(attachments, {
        fetch: fetchFn,
        timeoutMs: requestTimeoutMs,
      });
      for (const d of dropped) {
        logger.warn("添付を送れなかった。", {
          "todaimori.conversation.id": id,
          "todaimori.discord.message.id": messageId,
          "todaimori.discord.attachment.content_type": d.contentType,
          "todaimori.discord.attachment.size": d.size,
          "todaimori.discord.attachment.drop_reason": d.reason,
        });
      }
      const text = composeText(rawText, dropped);

      // 本文と system_prompt は debug でだけ載せる。
      logger.debug("入力を送る。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": decision.trigger,
        "todaimori.conversation.settings_source": decision.source,
        "todaimori.message.text": text,
        "todaimori.conversation.system_prompt": config.systemPrompt,
      });
      logger.info("入力を送る。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": decision.trigger,
        "todaimori.conversation.settings_source": decision.source,
        "todaimori.message.text_length": text.length,
        "todaimori.discord.attachment.sent_count": files.length,
        "todaimori.discord.attachment.dropped_count": dropped.length,
      });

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
          json: files.length === 0 ? { text } : { text, files },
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
    const { place, messageId, text, mentioned, attachments } = message;
    const resolved = resolveConversation(conversations(), place);
    const id = conversationId(idPrefix, place);
    if (resolved.trigger === "mention" && !mentioned) {
      logger.debug("mention が無いので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": resolved.trigger,
        "todaimori.conversation.settings_source": resolved.source,
        "todaimori.message.text_length": text.length,
      });
      return;
    }

    if (text === "" && attachments.length === 0) {
      logger.info("本文が空なので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.conversation.trigger": resolved.trigger,
        "todaimori.conversation.settings_source": resolved.source,
      });
      return;
    }

    const config = conversationConfig(resolved);
    const decision = {
      trigger: resolved.trigger,
      source: resolved.source,
    };
    await enqueue(() =>
      deliver(id, config, text, attachments, messageId, decision),
    );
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
        const stopped = await postStop(id);
        if (stopped.status !== 204 && stopped.status !== 404) {
          logger.warn("reset の前の停止に失敗した。", {
            "todaimori.conversation.id": id,
            "http.response.status_code": stopped.status,
            "todaimori.failure.detail": await readDetail(stopped),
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

  // 実行を止める。直列キューを通さず、送信を追い越して届く。
  const stop = async (id: string): Promise<number> =>
    (await postStop(id)).status;

  return { send, reset, stop };
}
