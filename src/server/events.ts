import type { ServerEvent } from "@ansanloms/todaimori-server";
import { EventSourceParserStream } from "eventsource-parser/stream";
import type { Logger } from "../logger.ts";

// 他のディレクトリが server の型を使うときは、ここを経由する。
export type { ServerEvent } from "@ansanloms/todaimori-server";

// サーバが種別を足すと、ここが欠けて tsc が落ちる。足し忘れに気付くために Record で持つ。
const knownTypes: Record<ServerEvent["type"], true> = {
  "conversation.running": true,
  "conversation.idle": true,
  "conversation.updated": true,
  "message.created": true,
  failure: true,
  "approval.requested": true,
  "approval.resolved": true,
  "approval.rejected": true,
  "question.requested": true,
  "question.resolved": true,
  "question.rejected": true,
  "scheduler.triggered": true,
};

// SSE の data を ServerEvent に直す。読めないものと未知の種別は undefined を返す。
export function parseServerEvent(
  data: string,
  logger: Logger,
): ServerEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch (error) {
    // JSON.parse の例外の文は入力の先頭の断片を含みうるので、WARN には長さだけを載せる。
    logger.warn("イベントの JSON を読めなかったので捨てる。", {
      "todaimori.event.data_length": data.length,
    });
    logger.debug("イベントの JSON を読めなかった理由。", {
      err: error,
      "todaimori.event.data_length": data.length,
    });
    return undefined;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    typeof value.type !== "string"
  ) {
    logger.warn("イベントの形が不正なので捨てる。");
    return undefined;
  }
  // サーバは種別を追加のみで増やすので、未知の種別は検証エラーにせず黙って無視する。
  // toString 等のプロトタイプ上のキーを拾わないよう、自前のキーだけで判定する。
  if (!Object.hasOwn(knownTypes, value.type)) {
    return undefined;
  }
  // サーバの package は型だけを出し schema を出さないので、実行時には全フィールドを検証できない。
  // type が既知であることだけを確かめ、残りはサーバの型を信じて asserts する。
  return value as ServerEvent;
}

// handler が Promise を返しても完了は待たない。待つと、Discord が遅いときに受信が詰まり、
// 無通信の判定にも響く。イベントの順序の保証は handler 側に残る。
// reject は捕まえてロガーに出す (捕まえないと unhandledRejection でプロセスが落ちる)。
// そのため close() も handler の処理の完了を待たない。終了時に待ちたい処理は、呼び出し側で管理する。
export type EventsHandler = {
  onOpen?(): void | Promise<void>;
  // 接続が終わるたびに呼ぶ。切断・エラー・無通信・status 異常のいずれでも呼び、
  // onOpen に至らなかった接続でも呼ぶ。close() で止めた場合は呼ばない。
  onClose?(): void | Promise<void>;
  onEvent(event: ServerEvent): void | Promise<void>;
};

function invokeHandler(
  logger: Logger,
  handler: string,
  call: () => void | Promise<void>,
): void {
  try {
    const result = call();
    if (result !== undefined && typeof result.then === "function") {
      result.then(undefined, (error: unknown) => {
        logger.error("イベントの handler が reject した。", {
          "todaimori.event.handler": handler,
          err: error,
        });
      });
    }
  } catch (error) {
    logger.error("イベントの handler が例外を投げた。", {
      "todaimori.event.handler": handler,
      err: error,
    });
  }
}

export type SubscribeEventsOptions = {
  url: string;
  handler: EventsHandler;
  logger: Logger;
  // 以下はテスト用の差し替え。
  fetch?: typeof fetch;
  idleTimeoutMs?: number;
  initialRetryMs?: number;
  maxRetryMs?: number;
};

export type EventsSubscription = {
  close(): Promise<void>;
};

// signal が abort されたら、元の promise が決着しなくても reject する。
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// GET /events (SSE) を購読する。切断と無通信では間隔を置いて繋ぎ直す。
// 切断中のイベントはサーバが再送しないので、取りこぼしは呼び出し側が許容する。
export function subscribeEvents(
  options: SubscribeEventsOptions,
): EventsSubscription {
  const { url, handler, logger } = options;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const idleTimeoutMs = options.idleTimeoutMs ?? 45_000;
  const initialRetryMs = options.initialRetryMs ?? 1_000;
  const maxRetryMs = options.maxRetryMs ?? 30_000;

  let closed = false;
  // 接続ごとの AbortController。close() が fetch と body の読み取りを止めるのに使う。
  let controller: AbortController | undefined;
  // 再接続の待機を中断するための手段。待機中でなければ undefined。
  let wake: (() => void) | undefined;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = undefined;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
    });

  let retryMs = initialRetryMs;

  // 1 回の接続を終わりまで処理し、終わった理由を返す。close() による中断では何も返さない。
  const connect = async (): Promise<string | undefined> => {
    const ac = new AbortController();
    controller = ac;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let idled: "header" | "body" | undefined;
    let received = false;
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<{ data: string }> | undefined;
    // 応答ヘッダを待つ間も無通信を数える。ヘッダを返さない相手に undici の既定まで待たされないため。
    const resetIdle = (phase: "header" | "body") => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idled = phase;
        ac.abort(new Error("無通信"));
      }, idleTimeoutMs);
    };
    try {
      resetIdle("header");
      response = await abortable(
        fetchFn(url, {
          headers: { Accept: "text/event-stream" },
          signal: ac.signal,
        }),
        ac.signal,
      );
      if (response.status !== 200) {
        return `サーバが ${response.status} を返した`;
      }
      const contentType = response.headers.get("Content-Type") ?? "";
      if (!contentType.toLowerCase().startsWith("text/event-stream")) {
        return `応答が text/event-stream ではない: ${contentType}`;
      }
      if (response.body === null) {
        return "応答に body が無い";
      }

      // 受信のたびに無通信タイマーを張り直す。keep-alive のコメント行もバイト列として数える。
      const counter = new TransformStream<
        Uint8Array<ArrayBuffer>,
        Uint8Array<ArrayBuffer>
      >({
        transform(chunk, streamController) {
          resetIdle("body");
          // 接続が成立しても何も届かず切れる相手には、間隔を伸ばし続ける。
          // 戻すのは、その接続で最初のバイト列を受け取ったときにする。
          if (!received) {
            received = true;
            retryMs = initialRetryMs;
          }
          streamController.enqueue(chunk);
        },
      });
      reader = response.body
        .pipeThrough(counter)
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream())
        .getReader();
      resetIdle("body");
      invokeHandler(logger, "onOpen", () => handler.onOpen?.());

      for (;;) {
        const { done, value } = await abortable(reader.read(), ac.signal);
        if (done) {
          return "stream が終了した";
        }
        if (closed) {
          return undefined;
        }
        const event = parseServerEvent(value.data, logger);
        if (event === undefined) {
          continue;
        }
        invokeHandler(logger, "onEvent", () => handler.onEvent(event));
      }
    } catch (error) {
      if (closed) {
        return undefined;
      }
      if (idled === "header") {
        return `${idleTimeoutMs}ms 応答ヘッダが届かなかった`;
      }
      return idled === "body"
        ? `${idleTimeoutMs}ms 無通信だった`
        : describeError(error);
    } finally {
      clearTimeout(idleTimer);
      ac.abort();
      // 読み捨てる body の後始末。cancel の reject を未処理のまま残さない。
      (reader?.cancel() ?? response?.body?.cancel())?.catch(() => {});
    }
  };

  const run = async () => {
    while (!closed) {
      const reason = await connect();
      if (closed) {
        return;
      }
      invokeHandler(logger, "onClose", () => handler.onClose?.());
      logger.warn("イベントの接続が切れたので繋ぎ直す。", {
        "todaimori.subscription.retry_delay_ms": retryMs,
        "todaimori.subscription.retry_reason": reason,
      });
      await sleep(retryMs);
      retryMs = Math.min(retryMs * 2, maxRetryMs);
    }
  };

  const loop = run().catch((error: unknown) => {
    logger.error("イベントの購読ループが想定外の例外で止まった。", {
      err: error,
    });
  });

  return {
    close() {
      closed = true;
      controller?.abort();
      wake?.();
      return loop;
    },
  };
}
