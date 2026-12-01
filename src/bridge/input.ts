import { prepareFiles } from "./files.ts";
import type { DroppedAttachment } from "./files.ts";
import type {
  IncomingAttachment,
  IncomingMessage,
} from "../discord/messages.ts";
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

// 発言を会話への入力として server へ送る。
export function createInputBridge(
  options: InputBridgeOptions,
): (message: IncomingMessage) => Promise<void> {
  const { api, idPrefix, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchFn = options.fetch ?? globalThis.fetch;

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
    rawText: string,
    attachments: IncomingAttachment[],
    messageId: string,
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
        "todaimori.message.text": text,
        "todaimori.conversation.system_prompt": config.systemPrompt,
      });
      logger.info("入力を送る。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
        "todaimori.message.text_length": text.length,
        "todaimori.discord.attachment.sent_count": files.length,
        "todaimori.discord.attachment.dropped_count": dropped.length,
      });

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

  return async (message) => {
    const { place, messageId, text, mentioned, attachments } = message;
    const resolved = resolveConversation(conversations(), place);
    if (resolved.trigger === "mention" && !mentioned) {
      return;
    }

    const id = `${idPrefix}:${
      place.kind === "thread" ? place.threadId : place.channelId
    }`;
    if (text === "" && attachments.length === 0) {
      logger.info("本文が空なので送らなかった。", {
        "todaimori.conversation.id": id,
        "todaimori.discord.message.id": messageId,
      });
      return;
    }

    const config: { model: string; effort: string; systemPrompt?: string } = {
      model: resolved.model,
      effort: resolved.effort,
    };
    if (resolved.systemPrompt !== undefined) {
      config.systemPrompt = resolved.systemPrompt;
    }

    const run = queue.then(() =>
      send(id, config, text, attachments, messageId),
    );
    queue = run;
    await run;
  };
}
