import type { Logger, LogAttributes } from "../logger.ts";
import type { Api } from "../server/api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "../server/http.ts";
import type { ResolvedConversation } from "../settings/resolve.ts";
import type { PreparedFile } from "./files.ts";

export type ConversationConfig = {
  model: string;
  effort: string;
  systemPrompt?: string;
};

// PUT の config を作る。trigger は server に送らない。systemPrompt が無ければキーごと省く。
export function conversationConfig(
  resolved: Pick<ResolvedConversation, "model" | "effort" | "systemPrompt">,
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

export type SendRequest = {
  id: string; // 会話 ID
  config: ConversationConfig;
  text: string;
  // 添付。省く、または空ならキーごと送らない。
  files?: PreparedFile[];
  // ログに足す項目 (todaimori.discord.message.id 等)。
  context: LogAttributes;
};

export type Sender = {
  // 直列キューに通して送る。server が入力を受理 (202) したら true を返す。失敗はログに残して false を返し、reject しない。
  send(request: SendRequest): Promise<boolean>;
  // 任意の処理を同じ直列キューに通す。task が reject してもキューは止まらない。
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  // キューに通さずに送る。enqueue の task の中から呼ぶ。send の結果と同じ。
  deliver(request: SendRequest): Promise<boolean>;
  // 会話の作成 (PUT)。同じ内容なら何も変えない。キューには通さない。
  putConversation(
    id: string,
    config: ConversationConfig,
  ): ReturnType<Api["conversations"][":id"]["$put"]>;
};

export type SenderOptions = {
  api: Api;
  logger: Logger;
  // server への要求 1 回ごとの打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

// 失敗した応答から server の detail を取り出す。本文が JSON でなくても落ちない。
export async function readDetail(response: {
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

// 会話の作成 (PUT) と入力の送信 (POST) を 1 本の直列キューに通す送り手を作る。
export function createSender(options: SenderOptions): Sender {
  const { api, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 送信は 1 本の直列キューに通す。PUT と POST が入れ違うと、server に届く順が要求の順と変わる。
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

  // 同じ内容の PUT は何も変えない。送るたびに打つ。
  const putConversation = (id: string, config: ConversationConfig) =>
    api.conversations[":id"].$put(
      {
        param: { id },
        json: { config },
      },
      { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
    );

  const deliver = async (request: SendRequest): Promise<boolean> => {
    const { id, config, text, files = [], context } = request;
    try {
      const put = await putConversation(id, config);
      if (put.status !== 200 && put.status !== 201) {
        logger.error("会話の作成に失敗した。", {
          "todaimori.conversation.id": id,
          ...context,
          "http.response.status_code": put.status,
          "todaimori.failure.detail": await readDetail(put),
        });
        return false;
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
          ...context,
          "http.response.status_code": post.status,
          "todaimori.failure.detail": await readDetail(post),
        });
        return false;
      }
      return true;
    } catch (error) {
      logger.error("server への送信に失敗した。", {
        "todaimori.conversation.id": id,
        ...context,
        err: error,
      });
      return false;
    }
  };

  return {
    send: (request) => enqueue(() => deliver(request)),
    enqueue,
    deliver,
    putConversation,
  };
}
