import type { InferRequestType } from "hono/client";
import type { Notice } from "../discord/notice.ts";
import type { Logger, LogAttributes } from "../logger.ts";
import type { Api } from "../server/api.ts";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  readDetail,
  timeoutInit,
} from "../server/http.ts";
import { PERMISSION_MODES, type PermissionMode } from "../settings/load.ts";
import type { ResolvedConversation } from "../settings/resolve.ts";
import type { PreparedFile } from "./files.ts";
import { replaceTemplateVariables } from "../settings/template.ts";

export type ConversationConfig = {
  model: string;
  effort: string;
  systemPrompt?: string;
  permissionMode?: PermissionMode;
};

// PUT の config を作る。trigger は server に送らない。systemPrompt と permissionMode が無ければキーごと省く。
// systemPrompt のテンプレート変数は vars で置き換える。
export function conversationConfig(
  resolved: Pick<
    ResolvedConversation,
    "model" | "effort" | "systemPrompt" | "permissionMode"
  >,
  vars: Record<string, string>,
): ConversationConfig {
  const config: ConversationConfig = {
    model: resolved.model,
    effort: resolved.effort,
  };
  if (resolved.systemPrompt !== undefined) {
    config.systemPrompt = replaceTemplateVariables(resolved.systemPrompt, vars);
  }
  if (resolved.permissionMode !== undefined) {
    config.permissionMode = resolved.permissionMode;
  }
  return config;
}

// server の PUT が受け取る config の型。
type ServerConversationConfig = InferRequestType<
  Api["conversations"][":id"]["$put"]
>["json"]["config"];
type ServerPermissionMode = NonNullable<
  ServerConversationConfig["permissionMode"]
>;

// client の permissionMode の一覧が server の型と合っているかを型検査で確かめる。
// 一覧に server が受けない値があれば satisfies が、server に一覧に無い値が増えれば下の satisfies が型検査で落ちる。
PERMISSION_MODES satisfies readonly ServerPermissionMode[];
true satisfies [ServerPermissionMode] extends [PermissionMode] ? true : never;

export type SendRequest = {
  id: string; // 会話 ID
  config: ConversationConfig;
  text: string;
  // 添付。省く、または空ならキーごと送らない。
  files?: PreparedFile[];
  // 入力が起こす実行のイベントに server が載せて返す印。省けば送らない。
  correlationId?: string;
  // 利用者の発言ではない入力 (定期実行の発火等)。true のときだけ送る。
  synthetic?: boolean;
  // ログに足す項目 (todaimori.discord.message.id 等)。
  context: LogAttributes;
};

// 送信の結果。失敗には原因の文を持たせる。
// rejected は、会話の PUT か入力の POST が 2xx 以外の応答を返した (server が入力を受け取っていないと確定した) ときだけ true になる。
// 通信の失敗・打ち切りでは付かない。server が受理したかを判断できないため。
export type SendResult =
  { ok: true } | { ok: false; reason: string; rejected?: true };

export type Sender = {
  // 直列キューに通して送る。server が入力を受理 (202) したら ok を返す。失敗はログに残して ok: false を返し、reject しない。
  send(request: SendRequest): Promise<SendResult>;
  // 任意の処理を同じ直列キューに通す。task が reject してもキューは止まらない。
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  // キューに通さずに送る。enqueue の task の中から呼ぶ。send の結果と同じ。
  deliver(request: SendRequest): Promise<SendResult>;
  // 会話の作成 (PUT)。同じ内容なら何も変えない。キューには通さない。
  putConversation(
    id: string,
    config: ConversationConfig,
  ): ReturnType<Api["conversations"][":id"]["$put"]>;
};

// 失敗を会話の channel へ通知する。同期で返し、例外は投げない。投稿先が無い会話 ID には何もしない。
export type Notify = (conversationId: string, notice: Notice) => void;

export type SenderOptions = {
  api: Api;
  logger: Logger;
  // server への要求 1 回ごとの打ち切り時間 (ミリ秒)。
  requestTimeoutMs?: number;
};

// 期待した status でなかった失敗の原因の文。
function statusReason(status: number, detail: string | undefined): string {
  return detail === undefined || detail === ""
    ? `server が ${status} を返した。`
    : `server が ${status} を返した。${detail}`;
}

// 例外の cause (1 段だけ) から添える情報を取り出す。code (文字列) があれば code、無ければ cause の文。取り出しで投げない。
function causeInfo(error: unknown): string | undefined {
  try {
    if (!(error instanceof Error)) {
      return undefined;
    }
    const cause: unknown = error.cause;
    if (cause === undefined || cause === null) {
      return undefined;
    }
    if (typeof cause === "object" && "code" in cause) {
      const { code } = cause;
      if (typeof code === "string" && code !== "") {
        return code;
      }
    }
    if (cause instanceof Error) {
      return cause.message === "" ? undefined : cause.message;
    }
    if (typeof cause === "string" && cause !== "") {
      return cause;
    }
  } catch {
    // getter が投げる等。cause 無しとして扱う。
  }
  return undefined;
}

// fetch の通信の失敗の code (TypeError が自分で持つ errno の形の文字列) を取り出す。取り出しで投げない。
// Bun は fetch と関係ない TypeError にも ERR_ で始まる code を付けるので、errno の形に限る。
function fetchFailureCode(error: unknown): string | undefined {
  try {
    if (error instanceof TypeError && "code" in error) {
      const { code } = error;
      if (
        typeof code === "string" &&
        /^E[A-Z0-9_]+$/.test(code) &&
        !code.startsWith("ERR_")
      ) {
        return code;
      }
    }
  } catch {
    // getter が投げる等。code 無しとして扱う。
  }
  return undefined;
}

// 通信の失敗・打ち切りの原因の文。cause に本当の理由があれば、括弧で添える。
// Bun の fetch は、接続・名前解決・TLS ハンドシェイク・切断の失敗では cause を持たず、code と英語の説明を TypeError 自体に入れる。code が errno の形なら、Node の fetch のときと同じ `fetch failed (code)` に揃える。
export function errorReason(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  const info = causeInfo(error);
  if (info !== undefined) {
    return `${base} (${info})`;
  }
  const code = fetchFailureCode(error);
  return code === undefined ? base : `fetch failed (${code})`;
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
      timeoutInit(requestTimeoutMs),
    );

  const deliver = async (request: SendRequest): Promise<SendResult> => {
    const {
      id,
      config,
      text,
      files = [],
      correlationId,
      synthetic,
      context,
    } = request;
    try {
      const put = await putConversation(id, config);
      if (put.status !== 200 && put.status !== 201) {
        const detail = await readDetail(put);
        logger.error("会話の作成に失敗した。", {
          "todaimori.conversation.id": id,
          ...context,
          "http.response.status_code": put.status,
          "todaimori.failure.detail": detail,
        });
        return {
          ok: false,
          reason: statusReason(put.status, detail),
          rejected: true,
        };
      }

      const post = await api.conversations[":id"].inputs.$post(
        {
          param: { id },
          json: {
            text,
            ...(files.length === 0 ? {} : { files }),
            ...(correlationId === undefined ? {} : { correlationId }),
            ...(synthetic === true ? { synthetic } : {}),
          },
        },
        timeoutInit(requestTimeoutMs),
      );
      if (post.status !== 202) {
        const detail = await readDetail(post);
        logger.error("入力の送信に失敗した。", {
          "todaimori.conversation.id": id,
          ...context,
          "http.response.status_code": post.status,
          "todaimori.failure.detail": detail,
        });
        return {
          ok: false,
          reason: statusReason(post.status, detail),
          rejected: true,
        };
      }
      return { ok: true };
    } catch (error) {
      logger.error("server への送信に失敗した。", {
        "todaimori.conversation.id": id,
        ...context,
        err: error,
      });
      return { ok: false, reason: errorReason(error) };
    }
  };

  return {
    send: (request) => enqueue(() => deliver(request)),
    enqueue,
    deliver,
    putConversation,
  };
}
