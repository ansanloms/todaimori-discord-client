import { spawn } from "node:child_process";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import { LoggerProvider } from "@opentelemetry/sdk-logs";
import { createLogger, LOG_LEVELS, type LogLevel } from "./logger.ts";
import { parseLogLine } from "./testing/logs.ts";

const FIXED = Temporal.Instant.from("2026-12-01T00:00:00.123Z");

// 出た 1 行の生の形。parseLogLine は平たくするので、符号化そのものはこちらで見る。
type AnyValue = Record<string, unknown>;
type RawLine = {
  resourceLogs: {
    resource: { attributes: { key: string; value: AnyValue }[] };
    scopeLogs: {
      scope: { name: string };
      logRecords: {
        timeUnixNano: string;
        observedTimeUnixNano: string;
        severityNumber: number;
        severityText: string;
        body: AnyValue;
        attributes: { key: string; value: AnyValue }[];
      }[];
    }[];
  }[];
};

function setup(level: LogLevel = "DEBUG") {
  const lines: string[] = [];
  const logger = createLogger({
    level,
    write: (line) => {
      lines.push(line);
    },
    now: () => FIXED,
  });
  return { lines, logger };
}

// 1 行 1 LogsData で、LogRecord が 1 件であることも確かめる。
function raw(line: string | undefined) {
  expect(line !== undefined).toBe(true);
  if (line === undefined) {
    expect.unreachable();
  }
  expect(!line.includes("\n")).toBe(true);
  const data = JSON.parse(line) as RawLine;
  expect(data.resourceLogs.length).toBe(1);
  expect(data.resourceLogs[0]?.scopeLogs.length).toBe(1);
  const records = data.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [];
  expect(records.length).toBe(1);
  return { data, record: records[0] };
}

const attributesOf = (line: string | undefined) =>
  parseLogLine(line ?? "").attributes;

// OTEL_SERVICE_NAME が実行する環境に在っても、既定の service.name を検査できるようにする。
delete process.env.OTEL_SERVICE_NAME;

function withEnv(name: string, value: string, run: () => void): void {
  const before = process.env[name];
  process.env[name] = value;
  try {
    run();
  } finally {
    if (before === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = before;
    }
  }
}

test("1 行に LogsData を 1 つ、その中に LogRecord を 1 件出す", () => {
  const { lines, logger } = setup();
  logger.info("始めた。");
  logger.info("続けた。");

  expect(lines.length).toBe(2);
  expect(parseLogLine(lines[0] ?? "").body).toBe("始めた。");
  expect(parseLogLine(lines[1] ?? "").body).toBe("続けた。");
  for (const line of lines) {
    raw(line);
  }
});

test("Issue #162 の形で出る (resource・scope・時刻・severity・body・属性)", () => {
  const { lines, logger } = setup();
  logger.info("要求を処理した。", {
    "todaimori.conversation.id": "discord:1",
    "http.response.status_code": 200,
  });

  const { data, record } = raw(lines[0]);
  expect(data.resourceLogs[0]?.resource).toStrictEqual({
    attributes: [
      {
        key: "service.name",
        value: { stringValue: "todaimori-discord-client" },
      },
    ],
  });
  expect(data.resourceLogs[0]?.scopeLogs[0]?.scope).toStrictEqual({
    name: "todaimori-discord-client",
  });
  const expected = FIXED.epochNanoseconds.toString();
  expect(record?.timeUnixNano).toBe(expected);
  expect(record?.observedTimeUnixNano).toBe(expected);
  expect(record?.severityNumber).toBe(9);
  expect(record?.severityText).toBe("INFO");
  expect(record?.body).toStrictEqual({ stringValue: "要求を処理した。" });
  expect(record?.attributes).toStrictEqual([
    {
      key: "todaimori.conversation.id",
      value: { stringValue: "discord:1" },
    },
    { key: "http.response.status_code", value: { intValue: 200 } },
  ]);
  expect(Object.keys(record ?? {}).sort()).toStrictEqual([
    "attributes",
    "body",
    "observedTimeUnixNano",
    "severityNumber",
    "severityText",
    "timeUnixNano",
  ]);
});

test("水準ごとの severityNumber と severityText", () => {
  const { lines, logger } = setup();
  logger.error("m");
  logger.warn("m");
  logger.info("m");
  logger.debug("m");

  expect(
    lines.map((line) => {
      const log = parseLogLine(line);
      return [log.severityNumber, log.severityText];
    }),
  ).toStrictEqual([
    [17, "ERROR"],
    [13, "WARN"],
    [9, "INFO"],
    [5, "DEBUG"],
  ]);
});

test("下限より低い水準は出さず、下限以上は出す", () => {
  const expected: Record<LogLevel, string[]> = {
    ERROR: ["ERROR"],
    WARN: ["ERROR", "WARN"],
    INFO: ["ERROR", "WARN", "INFO"],
    DEBUG: ["ERROR", "WARN", "INFO", "DEBUG"],
  };
  for (const level of LOG_LEVELS) {
    const { lines, logger } = setup(level);
    logger.error("m");
    logger.warn("m");
    logger.info("m");
    logger.debug("m");

    expect(
      lines.map((line) => parseLogLine(line).severityText),
      level,
    ).toStrictEqual(expected[level]);
  }
});

test("now を渡さなければ現在時刻を出す", () => {
  const lines: string[] = [];
  const logger = createLogger({
    level: "INFO",
    write: (line) => {
      lines.push(line);
    },
  });
  const before = Temporal.Now.instant().epochNanoseconds;
  logger.info("m");
  const after = Temporal.Now.instant().epochNanoseconds;

  const time = BigInt(raw(lines[0]).record?.timeUnixNano ?? "0");
  expect(time >= before && time <= after).toBe(true);
});

test("環境変数 OTEL_SERVICE_NAME が在れば service.name はそちらになり、scope の名前は変わらない", () => {
  withEnv("OTEL_SERVICE_NAME", "x", () => {
    const { lines, logger } = setup();
    logger.info("m");

    const { data } = raw(lines[0]);
    expect(data.resourceLogs[0]?.resource.attributes).toStrictEqual([
      { key: "service.name", value: { stringValue: "x" } },
    ]);
    expect(data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe(
      "todaimori-discord-client",
    );
  });
});

test("OTEL_SERVICE_NAME が空文字なら既定の service.name になる", () => {
  withEnv("OTEL_SERVICE_NAME", "", () => {
    const { lines, logger } = setup();
    logger.info("m");

    expect(
      raw(lines[0]).data.resourceLogs[0]?.resource.attributes[0]?.value
        .stringValue,
    ).toBe("todaimori-discord-client");
  });
});

test("整数は intValue、小数は doubleValue で出る", () => {
  const { lines, logger } = setup();
  logger.info("m", {
    "todaimori.discord.shard.id": 3,
    "todaimori.discord.post.piece_count": 1.5,
  });

  expect(raw(lines[0]).record?.attributes).toStrictEqual([
    { key: "todaimori.discord.shard.id", value: { intValue: 3 } },
    { key: "todaimori.discord.post.piece_count", value: { doubleValue: 1.5 } },
  ]);
});

test("NaN・Infinity と安全な整数の範囲を超える整数は、文字列にする", () => {
  const { lines, logger } = setup();
  logger.info("m", {
    "todaimori.discord.shard.id": Number.NaN,
    "todaimori.discord.gateway.close_code": Number.POSITIVE_INFINITY,
    "todaimori.discord.post.piece_count": 2 ** 70,
    "todaimori.discord.post.skipped_count": 2 ** 53 - 1,
  });

  expect(raw(lines[0]).record?.attributes).toStrictEqual([
    { key: "todaimori.discord.shard.id", value: { stringValue: "NaN" } },
    {
      key: "todaimori.discord.gateway.close_code",
      value: { stringValue: "Infinity" },
    },
    {
      key: "todaimori.discord.post.piece_count",
      value: { stringValue: String(2 ** 70) },
    },
    {
      key: "todaimori.discord.post.skipped_count",
      value: { intValue: 2 ** 53 - 1 },
    },
  ]);
});

test("undefined と null は属性にしない", () => {
  const { lines, logger } = setup();
  logger.info("m", {
    "todaimori.discord.guild.id": null,
    "todaimori.discord.user.id": undefined,
    "todaimori.discord.channel.id": "c1",
  });

  expect(attributesOf(lines[0])).toStrictEqual({
    "todaimori.discord.channel.id": "c1",
  });
});

test("上限を超える文字列は切って印を付け、上限内の文字列は変えない", () => {
  const { lines, logger } = setup();
  const exact = "z".repeat(10_000);
  logger.info("m", {
    "todaimori.message.text": exact,
    "todaimori.failure.detail": "d".repeat(20_000),
  });

  const attributes = attributesOf(lines[0]);
  expect(attributes["todaimori.message.text"]).toBe(exact);
  expect(String(attributes["todaimori.failure.detail"])).toMatch(
    /^d{10000}\.\.\. 10000 more characters$/,
  );
});

test("Error は exception.type・message・stacktrace に開き、err という属性は出さない", () => {
  const { lines, logger } = setup();
  const failure = new TypeError("上");
  logger.error("m", { err: failure, "todaimori.conversation.id": "c1" });

  const attributes = attributesOf(lines[0]);
  expect(attributes["exception.type"]).toBe("TypeError");
  expect(attributes["exception.message"]).toBe("上");
  expect(attributes["exception.stacktrace"]).toBe(failure.stack);
  expect(attributes["todaimori.conversation.id"]).toBe("c1");
  expect("err" in attributes).toBe(false);
  expect("todaimori.exception.properties" in attributes).toBe(false);
  expect("todaimori.exception.cause" in attributes).toBe(false);
  expect("todaimori.exception.errors" in attributes).toBe(false);
});

test("許可した 5 つの property は、string か有限の number のときだけ todaimori.exception.properties に載る", () => {
  const { lines, logger } = setup();
  const failure = Object.assign(new Error("a"), {
    code: "E_X",
    status: 500,
    errno: -2,
    syscall: "open",
    method: "POST",
  });
  logger.error("m", { err: failure });

  expect(
    attributesOf(lines[0])["todaimori.exception.properties"],
  ).toStrictEqual({
    code: "E_X",
    status: 500,
    errno: -2,
    syscall: "open",
    method: "POST",
  });
});

test("許可した名前でも、object・boolean・null・非有限の number は載せない", () => {
  const { lines, logger } = setup();
  logger.error("m", {
    err: Object.assign(new Error("a"), {
      code: { nested: "OBJECT-SECRET" },
      status: true,
      errno: Number.NaN,
      syscall: null,
      method: "GET",
    }),
  });

  expect(
    attributesOf(lines[0])["todaimori.exception.properties"],
  ).toStrictEqual({
    method: "GET",
  });
  expect(!lines[0]?.includes("OBJECT-SECRET")).toBe(true);
});

test("載せる property が無ければ todaimori.exception.properties を出さない", () => {
  const { lines, logger } = setup();
  logger.error("m", { err: new Error("a") });
  logger.error("m", {
    err: Object.assign(new Error("b"), { other: "x", code: { a: 1 } }),
  });

  for (const line of lines) {
    expect("todaimori.exception.properties" in attributesOf(line)).toBe(false);
  }
});

test("許可していない名前の property は、名前も値も行のどこにも出ない", () => {
  const { lines, logger } = setup();
  const failure = Object.assign(new Error("a"), {
    requestBody: { content: "SECRET-BODY" },
    url: "https://discord.com/api/v10/interactions/1/SECRET-TOKEN/callback",
    rawError: { message: "SECRET-RAW" },
    constructor: "SECRET-CTOR",
    code: 50035,
  });
  Object.defineProperty(failure, "__proto__", {
    value: "SECRET-PROTO",
    enumerable: true,
  });
  logger.error("m", { err: failure });

  const line = lines[0] ?? "";
  for (const word of [
    "SECRET-BODY",
    "SECRET-TOKEN",
    "SECRET-RAW",
    "SECRET-CTOR",
    "SECRET-PROTO",
    "requestBody",
    "rawError",
  ]) {
    expect(!line.includes(word), word).toBe(true);
  }
  expect(attributesOf(line)["todaimori.exception.properties"]).toStrictEqual({
    code: 50035,
  });
});

test("cause と errors の中の Error にも、property の絞り込みが掛かる", () => {
  const { lines, logger } = setup();
  const secret = {
    code: "E_IN",
    requestBody: "SECRET-BODY",
    url: "SECRET-URL",
  };
  logger.error("m", {
    err: new AggregateError([Object.assign(new Error("e0"), secret)], "束", {
      cause: Object.assign(new Error("c"), secret),
    }),
  });

  const attributes = attributesOf(lines[0]);
  const cause = attributes["todaimori.exception.cause"] as Record<
    string,
    unknown
  >;
  const errors = attributes["todaimori.exception.errors"] as Record<
    string,
    unknown
  >[];
  expect(cause.properties).toStrictEqual({ code: "E_IN" });
  expect(errors[0]?.properties).toStrictEqual({ code: "E_IN" });
  expect(!(lines[0] ?? "").includes("SECRET")).toBe(true);
});

test("cause の Error は type・message・stacktrace・properties・cause を持つ map になる", () => {
  const { lines, logger } = setup();
  const cause = Object.assign(new Error("内"), { code: "ENOTFOUND" });
  logger.error("m", { err: new Error("外", { cause }) });

  const value = attributesOf(lines[0])["todaimori.exception.cause"] as Record<
    string,
    unknown
  >;
  expect(value.type).toBe("Error");
  expect(value.message).toBe("内");
  expect(typeof value.stacktrace).toBe("string");
  expect(value.properties).toStrictEqual({ code: "ENOTFOUND" });
  expect("cause" in value).toBe(false);
});

test("cause は 5 段まで開き、それより先の Error は文字列にする", () => {
  const { lines, logger } = setup();
  let error = new Error("d6");
  for (const name of ["d5", "d4", "d3", "d2", "d1", "d0"]) {
    error = new Error(name, { cause: error });
  }
  logger.error("m", { err: error });

  const messages: unknown[] = [];
  let node = attributesOf(lines[0])["todaimori.exception.cause"] as unknown;
  while (typeof node === "object" && node !== null) {
    const map = node as Record<string, unknown>;
    messages.push(map.message);
    node = map.cause;
  }
  // d0 は err 自身。cause として開くのは d1〜d5 の 5 段で、d6 は文字列になる。
  expect(messages).toStrictEqual(["d1", "d2", "d3", "d4", "d5"]);
  expect(typeof node).toBe("string");
  expect(String(node)).toMatch(/d6/);
});

test("Error でない cause は中身を開かず String(value) にし、undefined の cause は属性を出さない", () => {
  const { lines, logger } = setup();
  logger.error("m", { err: new Error("a", { cause: "元" }) });
  logger.error("m", { err: new Error("b", { cause: null }) });
  logger.error("m", { err: new Error("c", { cause: undefined }) });
  logger.error("m", { err: new Error("d") });
  logger.error("m", {
    err: new Error("e", {
      cause: { headers: { authorization: "Bearer secret" } },
    }),
  });
  logger.error("m", { err: new Error("f", { cause: Symbol("sym") }) });
  logger.error("m", {
    err: new Error("g", {
      cause: {
        toString() {
          throw new Error("boom");
        },
      },
    }),
  });

  const [a, b, c, d, e, f, g] = lines.map((line) => attributesOf(line));
  expect(a?.["todaimori.exception.cause"]).toBe("元");
  expect(b?.["todaimori.exception.cause"]).toBe("null");
  expect("todaimori.exception.cause" in (c ?? {})).toBe(false);
  expect("todaimori.exception.cause" in (d ?? {})).toBe(false);
  expect(e?.["todaimori.exception.cause"]).toBe("[object Object]");
  expect(!(lines[4] ?? "").includes("secret")).toBe(true);
  expect(f?.["todaimori.exception.cause"]).toBe("Symbol(sym)");
  expect(g?.["todaimori.exception.cause"]).toBe("[文字列にできない値]");
});

test("AggregateError の errors は 10 個まで開き、超えた分は個数を文字列で残す", () => {
  const { lines, logger } = setup();
  const errors = Array.from({ length: 12 }, (_, i) => new Error(`e${i}`));
  logger.error("m", { err: new AggregateError(errors, "束") });

  const value = attributesOf(lines[0])[
    "todaimori.exception.errors"
  ] as unknown[];
  expect(value.length).toBe(11);
  expect((value[0] as Record<string, unknown>).message).toBe("e0");
  expect((value[9] as Record<string, unknown>).message).toBe("e9");
  expect(value[10]).toBe("... 2 more errors");
});

test("AggregateError の errors がちょうど 10 個なら、個数の行を足さない", () => {
  const { lines, logger } = setup();
  const errors = Array.from({ length: 10 }, (_, i) => new Error(`e${i}`));
  logger.error("m", { err: new AggregateError(errors, "束") });

  const value = attributesOf(lines[0])[
    "todaimori.exception.errors"
  ] as unknown[];
  expect(value.length).toBe(10);
  expect((value[9] as Record<string, unknown>).message).toBe("e9");
});

test("循環する cause でも投げず、1 行が出る", () => {
  const { lines, logger } = setup();
  const a = new Error("a");
  const b = new Error("b", { cause: a });
  a.cause = b;

  expect(() => logger.error("m", { err: a })).not.toThrow();
  expect(lines.length).toBe(1);
});

test("err が Error でなければ、中身を開かず exception.message に常に文字列で入る", () => {
  const { lines, logger } = setup();
  const values: unknown[] = [
    undefined,
    null,
    42,
    true,
    "oops",
    { headers: { authorization: "Bearer secret" } },
    Symbol("sym"),
  ];
  for (const err of values) {
    logger.error("m", { err });
  }
  logger.error("m", {
    err: {
      toString() {
        throw new Error("boom");
      },
    },
  });

  expect(lines.map((line) => attributesOf(line))).toStrictEqual([
    { "exception.message": "undefined" },
    { "exception.message": "null" },
    { "exception.message": "42" },
    { "exception.message": "true" },
    { "exception.message": "oops" },
    { "exception.message": "[object Object]" },
    { "exception.message": "Symbol(sym)" },
    { "exception.message": "[文字列にできない値]" },
  ]);
  expect(!lines.join("").includes("secret")).toBe(true);
  for (const line of lines) {
    const record = raw(line).record;
    expect(record?.attributes.map((a) => Object.keys(a.value))).toStrictEqual([
      ["stringValue"],
    ]);
  }
});

test("err という key が無ければ、exception の属性は出ない", () => {
  const { lines, logger } = setup();
  logger.error("m", { "todaimori.conversation.id": "c1" });

  expect(attributesOf(lines[0])).toStrictEqual({
    "todaimori.conversation.id": "c1",
  });
});

test("err 以外の key に在る Error は、exception.* に開かず文字列で載せる", () => {
  const { lines, logger } = setup();
  const attributes = {
    err: new TypeError("a"),
    other: new RangeError("b"),
  };
  logger.error("m", attributes);

  const out = attributesOf(lines[0]);
  expect(out["exception.message"]).toBe("a");
  expect(String(out.other)).toMatch(/RangeError: b/);
});

test("err の getter が投げても、投げずに置き換えの文字列を exception.message に入れる", () => {
  const { lines, logger } = setup();
  expect(() =>
    logger.error("m", {
      get err(): string {
        throw new Error("boom");
      },
      "todaimori.conversation.id": "c1",
    }),
  ).not.toThrow();

  const attributes = attributesOf(lines[0]);
  expect(String(attributes["exception.message"])).toMatch(/読めない値.*boom/);
  expect(attributes["todaimori.conversation.id"]).toBe("c1");
});

test("write と now が投げても、ロガーは投げず、続く呼び出しは出る", () => {
  let fail = true;
  const lines: string[] = [];
  const logger = createLogger({
    level: "INFO",
    write: (line) => {
      if (fail) {
        throw new Error("write failed");
      }
      lines.push(line);
    },
    now: () => {
      throw new Error("now failed");
    },
  });

  expect(() => logger.info("a")).not.toThrow();
  fail = false;
  expect(() => logger.info("b")).not.toThrow();
  expect(lines.length).toBe(1);
  expect(parseLogLine(lines[0] ?? "").body).toBe("b");
});

test("直列化に失敗したら、ERROR の代わりの行を 1 行出す", () => {
  const { lines, logger } = setup();
  // body が循環する object だと、直列化が投げる。型の上では渡せない値を、失敗を起こす手段として使う。
  const circular: Record<string, unknown> = { secret: "SECRET-VALUE" };
  circular.self = circular;
  expect(() =>
    logger.info(circular as unknown as string, {
      "todaimori.conversation.id": "ORIGINAL-ATTRIBUTE",
    }),
  ).not.toThrow();
  logger.info("次の行。");

  expect(lines.length).toBe(2);
  const { data, record } = raw(lines[0]);
  const log = parseLogLine(lines[0] ?? "");
  expect(log.severityText).toBe("ERROR");
  expect(log.severityNumber).toBe(17);
  expect(log.body).toBe("[object Object]");
  expect(typeof log.attributes["todaimori.log.failure_message"]).toBe("string");
  expect(Object.keys(log.attributes)).toStrictEqual([
    "todaimori.log.failure_message",
  ]);
  expect(!(lines[0] ?? "").includes("ORIGINAL-ATTRIBUTE")).toBe(true);
  expect(!(lines[0] ?? "").includes("SECRET-VALUE")).toBe(true);
  expect(data.resourceLogs[0]?.resource.attributes).toStrictEqual([
    { key: "service.name", value: { stringValue: "todaimori-discord-client" } },
  ]);
  expect(data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe(
    "todaimori-discord-client",
  );
  const expected = FIXED.epochNanoseconds.toString();
  expect(record?.timeUnixNano).toBe(expected);
  expect(record?.observedTimeUnixNano).toBe(expected);
  expect(parseLogLine(lines[1] ?? "").body).toBe("次の行。");
});

test("emit が失敗する経路でも、文字列でない body は文字列にして代わりの行を 1 行出す", () => {
  // epochNanoseconds が 1 回目の読み取りだけ投げる Instant。timeOf は読まず、SDK の emit の前の HrTime への変換で投げ、代わりの行を作るときは読める。
  const flakyInstant = (): Temporal.Instant => {
    const instant = Temporal.Instant.fromEpochNanoseconds(
      FIXED.epochNanoseconds,
    );
    let calls = 0;
    Object.defineProperty(instant, "epochNanoseconds", {
      get(): bigint {
        calls += 1;
        if (calls === 1) {
          throw new Error("epochNanoseconds failed");
        }
        return FIXED.epochNanoseconds;
      },
    });
    return instant;
  };
  const lines: string[] = [];
  const logger = createLogger({
    level: "INFO",
    write: (line) => {
      lines.push(line);
    },
    now: flakyInstant,
  });
  const circular: Record<string, unknown> = { secret: "SECRET-VALUE" };
  circular.self = circular;

  expect(() => logger.info(circular as unknown as string)).not.toThrow();
  expect(() =>
    logger.info({ nested: "SECRET-VALUE" } as unknown as string),
  ).not.toThrow();
  expect(() => logger.info("x".repeat(20_000))).not.toThrow();

  expect(lines.length).toBe(3);
  const [a, b, c] = lines.map((line) => parseLogLine(line));
  expect(a?.severityText).toBe("ERROR");
  expect(a?.body).toBe("[object Object]");
  expect(b?.body).toBe("[object Object]");
  expect(String(c?.body)).toMatch(/^x{10000}\.\.\. 10000 more characters$/);
  for (const line of lines) {
    expect(raw(line).record?.attributes.length).toBe(1);
    expect(!line.includes("SECRET-VALUE")).toBe(true);
  }
  // 代わりの行の時刻は、渡された時刻から取る。
  expect(raw(lines[0]).record?.timeUnixNano).toBe(
    FIXED.epochNanoseconds.toString(),
  );
  expect(String(a?.attributes["todaimori.log.failure_message"])).toMatch(
    /epochNanoseconds failed/,
  );
});

test("初期化に失敗したロガーは、呼び出しごとに ERROR の代わりの行を 1 行だけ出す", () => {
  const spy = spyOn(LoggerProvider.prototype, "getLogger").mockImplementation(
    () => {
      throw new Error("setup");
    },
  );
  onTestFinished(() => spy.mockRestore());
  const { lines, logger } = setup();

  expect(() => logger.info("x")).not.toThrow();

  expect(lines.length).toBe(1);
  const log = parseLogLine(lines[0] ?? "");
  expect(log.severityText).toBe("ERROR");
  expect(String(log.attributes["todaimori.log.failure_message"])).toMatch(
    /setup/,
  );
});

test("既定の出力先でロガーを作ると stdout の error を受け、何度作っても listener は 1 つしか増えない", () => {
  const before = process.stdout.listenerCount("error");
  createLogger({ level: "ERROR" });
  createLogger({ level: "ERROR" });
  createLogger({ level: "ERROR" });

  const after = process.stdout.listenerCount("error");
  expect(after - before <= 1).toBe(true);
});

test("標準出力の読み手が閉じても、プロセスは落ちない", async () => {
  const loggerUrl = new URL("./logger.ts", import.meta.url).href;
  const script = `
    import { createLogger } from ${JSON.stringify(loggerUrl)};
    const logger = createLogger({ level: "INFO" });
    for (let i = 0; i < 20000; i++) {
      logger.info("line", { "todaimori.message.text": "x".repeat(200) });
    }
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.once("data", () => {
    child.stdout.destroy();
  });

  const [code, signal] = await new Promise<[number | null, string | null]>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("close", (c, s) => resolve([c, s]));
    },
  );

  expect(!stderr.includes("Unhandled 'error' event"), stderr).toBe(true);
  expect(signal).toBe(null);
  expect(code, stderr).toBe(0);
}, 35_000);

test("epochNanoseconds が常に投げる時刻でも、代わりの行を 1 行出して投げない", () => {
  const brokenInstant = (): Temporal.Instant => {
    const instant = Temporal.Instant.fromEpochNanoseconds(
      FIXED.epochNanoseconds,
    );
    Object.defineProperty(instant, "epochNanoseconds", {
      get(): bigint {
        throw new Error("epochNanoseconds failed");
      },
    });
    return instant;
  };
  const lines: string[] = [];
  const logger = createLogger({
    level: "INFO",
    write: (line) => {
      lines.push(line);
    },
    now: brokenInstant,
  });

  expect(() => logger.info("x")).not.toThrow();
  expect(lines.length).toBe(1);
  expect(parseLogLine(lines[0] ?? "")?.body).toBe("x");
});
