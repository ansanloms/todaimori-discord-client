import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { ServerEvent } from "@ansanloms/todaimori-server";
import { parseServerEvent, subscribeEvents } from "./events.ts";
import { createLogger } from "../logger.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { ParsedLog } from "../testing/logs.ts";

const encoder = new TextEncoder();

// 時間は mock.timers で進める。実時間の sleep には頼らない。
// setImmediate は mock の対象外なので、stream の連鎖が進み切るまでの待ちに使う。
const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const tick = async (ms: number) => {
  mock.timers.tick(ms);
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
  const { logger, logs } = collectingLogger();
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
  return { calls, opened, events, logs, options };
}

// 繋ぎ直しの WARN に載った理由。
const retryReasons = (logs: ParsedLog[]) =>
  logs
    .filter((log) => log.severityText === "WARN")
    .map((log) => log.attributes["todaimori.subscription.retry_reason"]);

// タイマーを差し替えて body を走らせ、必ず元に戻す。
async function withEnv(body: () => Promise<void>) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await body();
  } finally {
    mock.timers.reset();
  }
}

const open =
  (s: ReturnType<typeof sse>): Step =>
  async () =>
    s.response();
const rejects: Step = async () => {
  throw new TypeError("fetch failed");
};

const silent = createLogger({ level: "ERROR", write: () => {} });

test("parseServerEvent: 有効なイベントを返す", () => {
  const event = parseServerEvent(
    JSON.stringify({ type: "conversation.idle", id: "x" }),
    silent,
  );

  assert.equal(event?.type, "conversation.idle");
});

test("parseServerEvent: 読めない値は undefined を返し、warn を出す", () => {
  const { logger, logs } = collectingLogger("WARN");
  const inputs = ["{", '{"id":"x"}', "null", "1", "[]", '"text"', '{"type":1}'];
  for (const data of inputs) {
    assert.equal(parseServerEvent(data, logger), undefined, data);
  }

  assert.equal(logs().length, inputs.length);
  assert.ok(logs().every((log) => log.severityText === "WARN"));
});

test("parseServerEvent: WARN の行に入力の断片を出さず、長さだけを載せる", () => {
  const { logger, lines, logs } = collectingLogger("WARN");

  assert.equal(parseServerEvent("SECRET-REPLY-BODY", logger), undefined);

  assert.equal(logs().length, 1);
  const [log] = logs();
  assert.equal(log?.severityText, "WARN");
  assert.equal(log?.attributes["todaimori.event.data_length"], 17);
  assert.ok(
    Object.keys(log?.attributes ?? {}).every(
      (key) => !key.startsWith("exception."),
    ),
  );
  assert.ok(lines.every((line) => !line.includes("SECRET")));
});

test("parseServerEvent: 例外は DEBUG の行にだけ載る", () => {
  const { logger, byLevel } = collectingLogger("DEBUG");

  assert.equal(parseServerEvent("SECRET-REPLY-BODY", logger), undefined);

  const debugLogs = byLevel("DEBUG");
  assert.equal(debugLogs.length, 1);
  assert.ok(debugLogs[0]?.attributes["exception.message"]);
  const warnLogs = byLevel("WARN");
  assert.equal(warnLogs.length, 1);
  assert.ok(
    Object.keys(warnLogs[0]?.attributes ?? {}).every(
      (key) => !key.startsWith("exception."),
    ),
  );
});

test("parseServerEvent: 未知の種別とプロトタイプ上のキーは undefined を返す", () => {
  for (const type of ["unknown.type", "toString", "constructor", "__proto__"]) {
    assert.equal(
      parseServerEvent(JSON.stringify({ type }), silent),
      undefined,
      type,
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

    assert.deepEqual(
      h.events.map((e) => e.type),
      ["conversation.idle", "failure"],
    );
    assert.equal(h.calls[0]?.url, "http://server.test/events");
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

    assert.equal(h.events.length, 0);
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

    assert.deepEqual(
      h.events.map((e) => e.type),
      ["failure"],
    );
    assert.equal(h.calls.length, 1);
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
    assert.equal(h.events.length, 0);
    s.push(text.slice(20));
    await flush();

    assert.equal(h.events.length, 1);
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
    assert.equal(h.calls.length, 1);
    await tick(100);

    assert.equal(h.calls.length, 2);
    second.push(eventData("failure"));
    await flush();
    assert.equal(h.events.length, 1);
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

    assert.equal(h.calls.length, 2);
    assert.deepEqual(retryReasons(h.logs()), ["reset"]);
    await sub.close();
  });
});

test("subscribeEvents: fetch が reject したら繋ぎ直し、onOpen は呼ばない", async () => {
  await withEnv(async () => {
    const h = createHarness([rejects, open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.opened, []);
    await tick(100);

    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.opened, [2]);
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
    assert.deepEqual(h.opened, []);
    await tick(100);

    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.opened, [2]);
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
    assert.deepEqual(h.opened, []);
    await tick(100);

    assert.equal(h.calls.length, 2);
    await sub.close();
  });
});

test("subscribeEvents: 無通信が idleTimeoutMs を超えたら繋ぎ直す", async () => {
  await withEnv(async () => {
    const h = createHarness([open(sse()), open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    await tick(999);
    assert.equal(h.calls.length, 1);
    await tick(1);
    assert.equal(h.calls[0]?.signal?.aborted, true);
    assert.equal(h.calls.length, 1);
    await tick(100);

    assert.equal(h.calls.length, 2);
    assert.deepEqual(retryReasons(h.logs()), ["1000ms 無通信だった"]);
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

    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0]?.signal?.aborted, false);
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
    assert.equal(h.calls.length, 1);

    // 待ちは 100, 200, 300 (上限), 300。
    for (const [wait, expected] of [
      [100, 2],
      [200, 3],
      [300, 4],
      [300, 5],
    ] as const) {
      await tick(wait - 1);
      assert.equal(h.calls.length, expected - 1, `${wait} の手前`);
      await tick(1);
      assert.equal(h.calls.length, expected, `${wait} の後`);
    }

    // 5 回目の次の待ちは上限の 300。そこで接続が成立する。
    await tick(299);
    assert.equal(h.calls.length, 5);
    await tick(1);
    assert.equal(h.calls.length, 6);
    assert.deepEqual(h.opened, [6]);

    // バイト列を受け取った後に切れたら、待ちは initialRetryMs に戻る。
    established.push(": keep-alive\n\n");
    await flush();
    established.end();
    await flush();
    await tick(99);
    assert.equal(h.calls.length, 6);
    await tick(1);
    assert.equal(h.calls.length, 7);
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
    assert.equal(h.calls[0]?.signal?.aborted, true);
    try {
      s.push(eventData("failure"));
    } catch {
      // cancel 済みの stream への enqueue は投げる。close 後に届かないことだけ確かめる。
    }
    await tick(10_000);

    assert.equal(h.calls.length, 1);
    assert.equal(h.events.length, 0);
  });
});

test("subscribeEvents: 再接続の待機中の close() でも止まる", async () => {
  await withEnv(async () => {
    const h = createHarness([rejects, open(sse())]);
    const sub = subscribeEvents(h.options);
    await flush();
    await sub.close();
    await tick(10_000);

    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.opened, []);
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

    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.opened, []);
    assert.equal(h.events.length, 0);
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

    assert.deepEqual(
      h.events.map((e) => e.type),
      ["conversation.idle"],
    );
    assert.equal(h.calls.length, 1);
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

    assert.equal(h.events.length, 1);
    assert.equal(h.calls.length, 1);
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
    assert.equal(h.calls.length, 1);

    // 待ちは 100, 200, 300 (上限), 300。onOpen は成立のたびに呼ばれる。
    for (const [wait, expected] of [
      [100, 2],
      [200, 3],
      [300, 4],
      [300, 5],
    ] as const) {
      await tick(wait - 1);
      assert.equal(h.calls.length, expected - 1, `${wait} の手前`);
      await tick(1);
      assert.equal(h.calls.length, expected, `${wait} の後`);
    }
    assert.deepEqual(h.opened, [1, 2, 3, 4, 5]);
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
    assert.equal(h.calls.length, 3);
    // 3 回目の接続でバイト列を受け取ってから切れる。待ちは 400 ではなく initialRetryMs に戻る。
    first.push(": keep-alive\n\n");
    await flush();
    first.end();
    await flush();
    await tick(99);
    assert.equal(h.calls.length, 3);
    await tick(1);
    assert.equal(h.calls.length, 4);

    // 何も届かずに切れた次の待ちは 2 倍の 200 になる。
    second.end();
    await flush();
    await tick(199);
    assert.equal(h.calls.length, 4);
    await tick(1);
    assert.equal(h.calls.length, 5);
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

    assert.deepEqual(h.opened, [1, 2]);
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
    assert.equal(h.calls[0]?.signal?.aborted, false);
    await tick(1);
    assert.equal(h.calls[0]?.signal?.aborted, true);
    assert.deepEqual(h.opened, []);
    await tick(100);

    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.opened, [2]);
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

    assert.deepEqual(h.opened, [1]);
    await sub.close();
  });
});

// unhandledRejection を実際に検出する。検出器は必ず外す。
async function collectUnhandled(body: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => {
    seen.push(reason);
  };
  process.on("unhandledRejection", listener);
  try {
    await body();
    await flush();
  } finally {
    process.off("unhandledRejection", listener);
  }
  return seen;
}

test("subscribeEvents: onEvent が reject する Promise を返しても、次のイベントが渡る", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    let count = 0;
    const seen = await collectUnhandled(async () => {
      const sub = subscribeEvents({
        ...h.options,
        handler: {
          onEvent: async (event) => {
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
      await sub.close();
    });

    assert.deepEqual(seen, []);
    assert.deepEqual(
      h.events.map((e) => e.type),
      ["conversation.idle"],
    );
  });
});

test("subscribeEvents: onOpen が reject する Promise を返しても、イベントが渡る", async () => {
  await withEnv(async () => {
    const s = sse();
    const h = createHarness([open(s)]);
    const seen = await collectUnhandled(async () => {
      const sub = subscribeEvents({
        ...h.options,
        handler: {
          onOpen: async () => {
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
      await sub.close();
    });

    assert.deepEqual(seen, []);
    assert.equal(h.events.length, 1);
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
    assert.deepEqual(closed, []);
    first.end();
    await flush();
    assert.deepEqual(closed, [1]);
    await tick(100);
    assert.deepEqual(h.opened, [1]);
    assert.deepEqual(closed, [1, 2]);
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
    assert.equal(closed, 0);
  });
});
