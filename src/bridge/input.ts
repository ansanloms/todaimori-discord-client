import type { IncomingMessage } from "../discord/messages.ts";
import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { resolveConversation } from "../settings/resolve.ts";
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

// 発言を会話への入力として server へ送る。
export function createInputBridge(
  options: InputBridgeOptions,
): (message: IncomingMessage) => Promise<void> {
  const { api, idPrefix, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 送信は 1 本の直列キューに通す。PUT と POST が発言の間で入れ違うと、server に届く順が発言の順と変わる。
  // 利用者は 1 人なので、会話ごとには分けない。
  let queue: Promise<void> = Promise.resolve();

  const send = async (
    id: string,
    config: {
      model: string;
      effort: string;
      systemPrompt?: string;
    },
    text: string,
    messageId: string,
  ): Promise<void> => {
    try {
      // 同じ内容の PUT は何も変えない。発言のたびに打つ。
      const put = await api.conversations[":id"].$put(
        {
          param: { id },
          json: { config },
        },
        { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
      );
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

  return async (message) => {
    const { place, messageId, text, mentioned } = message;
    const resolved = resolveConversation(conversations(), place);
    if (resolved.trigger === "mention" && !mentioned) {
      return;
    }

    const id = `${idPrefix}:${
      place.kind === "thread" ? place.threadId : place.channelId
    }`;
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

    const config: { model: string; effort: string; systemPrompt?: string } = {
      model: resolved.model,
      effort: resolved.effort,
    };
    if (resolved.systemPrompt !== undefined) {
      config.systemPrompt = resolved.systemPrompt;
    }

    const run = queue.then(() => send(id, config, text, messageId));
    queue = run;
    await run;
  };
}
