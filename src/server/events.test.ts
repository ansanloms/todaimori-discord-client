import { inspect } from "node:util";
import { expect, jest, test } from "bun:test";
import type { ServerEvent } from "@ansanloms/todaimori-server";
import { parseServerEvent, subscribeEvents } from "./events.ts";
import { recordingLogger } from "../testing/logger.ts";
import type { LoggedLine } from "../testing/logger.ts";

const encoder = new TextEncoder();

// 時間は fake timer で進める。実時間の sleep には頼らない。
// setImmediate は fake timer の対象外なので、stream の連鎖が進み切るまでの待ちに使う。
const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const tick = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flush();
};

// 差し替え用の SSE の応答。push で送り、end で正常終了、fail で読み取りの失敗にする。
function sse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: () =>
      new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
    fail: (error: Error) => controller.error(error),
  };
}

const eventData = (type: string) => `data: ${JSON.stringify({ type })}\n\n`;

type Step = () => Promise<Response>;

// steps を順に返す fetch。使い切った後の呼び出しは、応答しないまま待つ。
function createHarness(steps: Step[]) {
  const calls: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const opened: number[] = [];
  const events: ServerEvent[] = [];
  const logger = recordingLogger();
  const { lines } = logger;
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), signal: init?.signal });
    const step = steps[calls.length - 1];
    return step === undefined ? new Promise<Response>(() => {}) : step();
  }) as typeof fetch;
  const options = {
    url: "http://server.test/events",
    logger,
    fetch: fetchFn,
    idleTimeoutMs: 1_000,
    initialRetryMs: 100,
    maxRetryMs: 300,
    handler: {
      onOpen: () => {
        opened.push(calls.length);
      },
      onEvent: (event: ServerEvent) => {
        events.push(event);
      },
    },
  };
  return { calls, opened, events, lines, options };
}

// 繋ぎ直しの WARN に載った理由。
const retryReasons = (logs: LoggedLine[]) =>
  logs
    .filter((log) => log.level === "warn")
    .map((log) => log.context["todaimori.subscription.retry_reason"]);

// タイマーを差し替えて body を走らせ、必ず元に戻す。
async function withEnv(body: () => Promise<void>) {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await body();
  } finally {
    jest.useRealTimers();
  }
}

const open =
  (s: ReturnType<typeof sse>): Step =>
  async () =>
    s.response();
const rejects: Step = async () => {
  throw new TypeError("fetch failed");
};

const silent = recordingLogger("ERROR");

test("parseServerEvent: 有効なイベントを返す", () => {
  const event = parseServerEvent(
    JSON.stringify({ type: "conversation.idle", id: "x" }),
    silent,
  );

  expect(event?.type).toBe("conversation.idle");
});

test("parseServerEvent: 読めない値は undefined を返し、warn を出す", () => {
  const logger = recordingLogger("WARN");
  const { lines } = logger;
  const inputs = ["{", '{"id":"x"}', "null", "1", "[]", '"text"', '{"type":1}'];
  for (const data of inputs) {
    expect(parseServerEvent(data, logger), data).toBe(undefined);
  }

  expect(lines.length).toBe(inputs.length);
  expect(lines.every((log) => log.level === "warn")).toBe(true);
});

test("parseServerEvent: WARN の行に入力の断片を出さず、長さだけを載せる", () => {
  const logger = recordingLogger("WARN");
  const { lines } = logger;

  expect(parseServerEvent("SECRET-REPLY-BODY", logger)).toBe(undefined);

  expect(lines.length).toBe(1);
  const [log] = lines;
  expect(log?.level).toBe("warn");
  expect(log?.context["todaimori.event.data_length"]).toBe(17);
  expect(
    Object.keys(log?.context ?? {}).every(
      (key) => key !== "err" && !key.startsWith("exception."),
    ),
  ).toBe(true);
  expect(inspect(lines, { depth: Infinity }).includes("SECRET")).toBe(false);
});

test("parseServerEvent: 例外は DEBUG の行にだけ載る", () => {
  const logger = recordingLogger("DEBUG");
  const { linesOf } = logger;

  expect(parseServerEvent("SECRET-REPLY-BODY", logger)).toBe(undefined);

  const debugLogs = linesOf("debug");
  expect(debugLogs.length).toBe(1);
  expect((debugLogs[0]?.context.err as Error).message).toBeTruthy();
  const warnLogs = linesOf("warn");
  expect(warnLogs.length).toBe(1);
  expect(
    Object.keys(warnLogs[0]?.context ?? {}).every(
      (key) => key !== "err" && !key.startsWith("exception."),
    ),
  ).toBe(true);
});

test("parseServerEvent: 未知の種別とプロトタイプ上のキーは undefined を返す", () => {
  for (const type of ["unknown.type", "toString", "constructor", "__proto__"]) {
    expect(parseServerEvent(JSON.stringify({ type }), silent), type).toBe(
      undefined,
    );
  }
});

test("subscribeEvents: 有効なイベントを onEvent に渡し、Accept を付けて繋ぐ", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const sub = subscribeEvents(h.options);
    await flush();
    s.push(eventData("conversation.idle") + eventData("failure"));
    await flush();

    expect(h.events.map((e) => e.type)).toStrictEqual([
      "conversation.idle",
      "failure",
    ]);
    expect(h.calls[0]?.url).toBe("http://server.test/events");
    await sub.close();
  });
});

test("subscribeEvents: コメント行だけでは onEvent が呼ばれない", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const sub = subscribeEvents(h.options);
    await flush();
    s.push(": keep-alive\n\n");
    await flush();

    expect(h.events.length).toBe(0);
    await sub.close();
  });
});

test("subscribeEvents: 未知の種別は無視し、不正な JSON は読み飛ばして次を渡す", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const sub = subscribeEvents(h.options);
    await flush();
    s.push(eventData("unknown.type"));
    s.push("data: {not json\n\n");
    s.push(eventData("failure"));
    await flush();

    expect(h.events.map((e) => e.type)).toStrictEqual(["failure"]);
    expect(h.calls.length).toBe(1);
    await sub.close();
  });
});

test("subscribeEvents: 割れて届いたイベントは 1 回だけ渡す", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const sub = subscribeEvents(h.options);
    await flush();
    const text = eventData("message.created");
    s.push(text.slice(0, 7));
    await flush();
    s.push(text.slice(7, 20));
    await flush();
    expect(h.events.length).toBe(0);
    s.push(text.slice(20));
    await flush();

    expect(h.events.length).toBe(1);
    await sub.close();
  });
});

test("subscribeEvents: stream が終わったら繋ぎ直す", async () => {
  await withEnv(async () => {
    const first = sse();
    const second = sse();
    const h = createHarness([open(first), open(second)]);
    const sub = subscribeEvents(h.options);
    await flush();
    first.end();
    await flush();
    expect(h.calls.length).toBe(1);
    await tick(100);

    expect(h.calls.length).toBe(2);
    second.push(eventData("failure"));
    await flush();
    expect(h.events.length).toBe(1);
    await sub.close();
  });
});

test("subscribeEvents: 読み取りの失敗で繋ぎ直す", async () => {
  await withEnv(async () => {
    const first = sse();
    const h = createHarness([open(first), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    first.fail(new Error("reset"));
    await flush();
    await tick(100);

    expect(h.calls.length).toBe(2);
    expect(retryReasons(h.lines)).toStrictEqual(["reset"]);
    await sub.close();
  });
});

test("subscribeEvents: fetch が reject したら繋ぎ直し、onOpen は呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([rejects, open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    expect(h.calls.length).toBe(1);
    expect(h.opened).toStrictEqual([]);
    await tick(100);

    expect(h.calls.length).toBe(2);
    expect(h.opened).toStrictEqual([2]);
    await sub.close();
  });
});

test("subscribeEvents: status が 200 以外なら繋ぎ直し、onOpen は呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([
      async () =>
        new Response("error", {
          status: 500,
          headers: { "Content-Type": "text/event-stream" },
        }),
      open(sse()),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    expect(h.opened).toStrictEqual([]);
    await tick(100);

    expect(h.calls.length).toBe(2);
    expect(h.opened).toStrictEqual([2]);
    await sub.close();
  });
});

test("subscribeEvents: Content-Type が違えば繋ぎ直し、onOpen は呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([
      async () =>
        new Response("{}", { headers: { "Content-Type": "application/json" } }),
      open(sse()),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    expect(h.opened).toStrictEqual([]);
    await tick(100);

    expect(h.calls.length).toBe(2);
    await sub.close();
  });
});

test("subscribeEvents: 無通信が idleTimeoutMs を超えたら繋ぎ直す", async () => {
  await withEnv(async () => {
    const h = createHarness([open(sse()), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    await tick(999);
    expect(h.calls.length).toBe(1);
    await tick(1);
    expect(h.calls[0]?.signal?.aborted).toBe(true);
    expect(h.calls.length).toBe(1);
    await tick(100);

    expect(h.calls.length).toBe(2);
    expect(retryReasons(h.lines)).toStrictEqual(["1000ms 無通信だった"]);
    await sub.close();
  });
});

test("subscribeEvents: keep-alive が届いている間は無通信とみなさない", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    for (let i = 0; i < 5; i++) {
      await tick(900);
      s.push(": keep-alive\n\n");
      await flush();
    }

    expect(h.calls.length).toBe(1);
    expect(h.calls[0]?.signal?.aborted).toBe(false);
    await sub.close();
  });
});

test("subscribeEvents: 間隔は倍になり、上限で止まり、バイト列を受け取った接続の後で戻る", async () => {
  await withEnv(async () => {
    const established = sse();
    const h = createHarness([
      rejects,
      rejects,
      rejects,
      rejects,
      rejects,
      open(established),
      rejects,
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    expect(h.calls.length).toBe(1);

    // 待ちは 100, 200, 300 (上限), 300。
    for (const [wait, expected] of [
      [100, 2],
      [200, 3],
      [300, 4],
      [300, 5],
    ] as const) {
      await tick(wait - 1);
      expect(h.calls.length, `${wait} の手前`).toBe(expected - 1);
      await tick(1);
      expect(h.calls.length, `${wait} の後`).toBe(expected);
    }

    // 5 回目の次の待ちは上限の 300。そこで接続が成立する。
    await tick(299);
    expect(h.calls.length).toBe(5);
    await tick(1);
    expect(h.calls.length).toBe(6);
    expect(h.opened).toStrictEqual([6]);

    // バイト列を受け取った後に切れたら、待ちは initialRetryMs に戻る。
    established.push(": keep-alive\n\n");
    await flush();
    established.end();
    await flush();
    await tick(99);
    expect(h.calls.length).toBe(6);
    await tick(1);
    expect(h.calls.length).toBe(7);
    await sub.close();
  });
});

test("subscribeEvents: 受信中の close() でループが止まり、以降は何も呼ばない", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    await sub.close();
    expect(h.calls[0]?.signal?.aborted).toBe(true);
    try {
      s.push(eventData("failure"));
    } catch {
      // cancel 済みの stream への enqueue は投げる。close 後に届かないことだけ確かめる。
    }
    await tick(10_000);

    expect(h.calls.length).toBe(1);
    expect(h.events.length).toBe(0);
  });
});

test("subscribeEvents: 再接続の待機中の close() でも止まる", async () => {
  await withEnv(async () => {
    const h = createHarness([rejects, open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    await sub.close();
    await tick(10_000);

    expect(h.calls.length).toBe(1);
    expect(h.opened).toStrictEqual([]);
  });
});

test("subscribeEvents: fetch の応答待ち中の close() でも止まる", async () => {
  await withEnv(async () => {
    // 応答はあとから返す。close 後に返った応答には handler を呼ばない。
    let respond!: (response: Response) => void;
    const h = createHarness([
      () => new Promise<Response>((resolve) => (respond = resolve)),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    await sub.close();
    respond(sse().response());
    await tick(10_000);

    expect(h.calls.length).toBe(1);
    expect(h.opened).toStrictEqual([]);
    expect(h.events.length).toBe(0);
  });
});

test("subscribeEvents: close() を 2 回呼んでも解決する", async () => {
  await withEnv(async () => {
    const h = createHarness([open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();

    await sub.close();
    await sub.close();
  });
});

test("subscribeEvents: onEvent が例外を投げても次のイベントが渡る", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    let count = 0;
    const sub = subscribeEvents({
      ...h.options,
      handler: {
        onEvent: (event) => {
          count++;
          if (count === 1) {
            throw new Error("boom");
          }
          h.events.push(event);
        },
      },
    });
    await flush();
    s.push(eventData("failure") + eventData("conversation.idle"));
    await flush();

    expect(h.events.map((e) => e.type)).toStrictEqual(["conversation.idle"]);
    expect(h.calls.length).toBe(1);
    await sub.close();
  });
});

test("subscribeEvents: onOpen が例外を投げてもイベントが渡る", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const sub = subscribeEvents({
      ...h.options,
      handler: {
        onOpen: () => {
          throw new Error("boom");
        },
        onEvent: (event) => {
          h.events.push(event);
        },
      },
    });
    await flush();
    s.push(eventData("failure"));
    await flush();

    expect(h.events.length).toBe(1);
    expect(h.calls.length).toBe(1);
    await sub.close();
  });
});

test("subscribeEvents: 成立してすぐ終わる接続が続くと、間隔が倍になっていく", async () => {
  await withEnv(async () => {
    const closing = (): Step => async () => {
      const s = sse();
      s.end();
      return s.response();
    };
    const h = createHarness([
      closing(),
      closing(),
      closing(),
      closing(),
      closing(),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    expect(h.calls.length).toBe(1);

    // 待ちは 100, 200, 300 (上限), 300。onOpen は成立のたびに呼ばれる。
    for (const [wait, expected] of [
      [100, 2],
      [200, 3],
      [300, 4],
      [300, 5],
    ] as const) {
      await tick(wait - 1);
      expect(h.calls.length, `${wait} の手前`).toBe(expected - 1);
      await tick(1);
      expect(h.calls.length, `${wait} の後`).toBe(expected);
    }
    expect(h.opened).toStrictEqual([1, 2, 3, 4, 5]);
    await sub.close();
  });
});

test("subscribeEvents: バイト列を 1 つでも受け取った接続の後は initialRetryMs に戻る", async () => {
  await withEnv(async () => {
    const first = sse();
    const second = sse();
    const h = createHarness([
      rejects,
      rejects,
      open(first),
      open(second),
      open(sse()),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    await tick(100);
    await tick(200);
    expect(h.calls.length).toBe(3);
    // 3 回目の接続でバイト列を受け取ってから切れる。待ちは 400 ではなく initialRetryMs に戻る。
    first.push(": keep-alive\n\n");
    await flush();
    first.end();
    await flush();
    await tick(99);
    expect(h.calls.length).toBe(3);
    await tick(1);
    expect(h.calls.length).toBe(4);

    // 何も届かずに切れた次の待ちは 2 倍の 200 になる。
    second.end();
    await flush();
    await tick(199);
    expect(h.calls.length).toBe(4);
    await tick(1);
    expect(h.calls.length).toBe(5);
    await sub.close();
  });
});

test("subscribeEvents: 成立した接続が 2 回あれば onOpen が 2 回呼ばれる", async () => {
  await withEnv(async () => {
    const first = sse();
    const h = createHarness([open(first), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    first.end();
    await flush();
    await tick(100);

    expect(h.opened).toStrictEqual([1, 2]);
    await sub.close();
  });
});

test("subscribeEvents: fetch が idleTimeoutMs の間解決しなければ abort して繋ぎ直し、onOpen は呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([
      () => new Promise<Response>(() => {}),
      open(sse()),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();
    await tick(999);
    expect(h.calls[0]?.signal?.aborted).toBe(false);
    await tick(1);
    expect(h.calls[0]?.signal?.aborted).toBe(true);
    expect(h.opened).toStrictEqual([]);
    await tick(100);

    expect(h.calls.length).toBe(2);
    expect(h.opened).toStrictEqual([2]);
    await sub.close();
  });
});

test("subscribeEvents: 大文字を含む Content-Type でも接続が成立する", async () => {
  await withEnv(async () => {
    const h = createHarness([
      async () =>
        new Response(sse().response().body, {
          headers: { "Content-Type": "Text/Event-Stream; charset=utf-8" },
        }),
    ]);
    const sub = subscribeEvents(h.options);
    await flush();

    expect(h.opened).toStrictEqual([1]);
    await sub.close();
  });
});

test("subscribeEvents: 切断のたびに onClose が呼ばれ、onOpen に至らない接続でも呼ばれる", async () => {
  await withEnv(async () => {
    const first = sse();
    const h = createHarness([open(first), rejects, open(sse())]);
    const closed: number[] = [];
    const sub = subscribeEvents({
      ...h.options,
      handler: {
        ...h.options.handler,
        onClose: () => {
          closed.push(h.calls.length);
        },
      },
    });
    await flush();
    expect(closed).toStrictEqual([]);
    first.end();
    await flush();
    expect(closed).toStrictEqual([1]);
    await tick(100);
    expect(h.opened).toStrictEqual([1]);
    expect(closed).toStrictEqual([1, 2]);
    await sub.close();
  });
});

test("subscribeEvents: close() で止めたときは onClose を呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([open(sse())]);
    let closed = 0;
    const sub = subscribeEvents({
      ...h.options,
      handler: {
        ...h.options.handler,
        onClose: () => {
          closed += 1;
        },
      },
    });
    await flush();
    await sub.close();
    await tick(10_000);
    expect(closed).toBe(0);
  });
});
