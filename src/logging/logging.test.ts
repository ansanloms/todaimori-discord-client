import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { test, expect } from "bun:test";
import { inspect } from "node:util";
import { LOG_LEVELS, type LogLevel } from "../logLevel.ts";
import { createLogger as createTypedLogger } from "./logging.ts";

// 属性の名前は LogAttributes の型に限られるので、任意の名前と値を渡せる型にして使う。
interface LooseLogger {
  debug(msg: string, context?: LooseContext): void;
  info(msg: string, context?: LooseContext): void;
  warn(msg: string, context?: LooseContext): void;
  error(msg: string, context?: LooseContext): void;
}
type LooseContext = Record<string, unknown> | (() => Record<string, unknown>);
const createLogger: (
  deps: Parameters<typeof createTypedLogger>[0],
) => LooseLogger = createTypedLogger;

const fixed = () => Temporal.Instant.from("2026-12-01T00:00:00.123Z");

// OTLP の AnyValue と属性の、検査用の読み方。
interface AnyValue {
  stringValue?: string;
  intValue?: number | string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: AnyValue[] };
  kvlistValue?: { values: KeyValue[] };
}
interface KeyValue {
  key: string;
  value: AnyValue;
}
interface LogRecord {
  timeUnixNano: string;
  observedTimeUnixNano: string;
  severityNumber: number;
  severityText: string;
  body: AnyValue;
  attributes: KeyValue[];
}
interface LogsData {
  resourceLogs: {
    resource: { attributes: KeyValue[] };
    scopeLogs: { scope: { name: string }; logRecords: LogRecord[] }[];
  }[];
}

// AnyValue を JS の値に戻す。
function plain(value: AnyValue): unknown {
  if (value.stringValue !== undefined) {
    return value.stringValue;
  }
  if (value.intValue !== undefined) {
    return Number(value.intValue);
  }
  if (value.doubleValue !== undefined) {
    return value.doubleValue;
  }
  if (value.boolValue !== undefined) {
    return value.boolValue;
  }
  if (value.arrayValue !== undefined) {
    return value.arrayValue.values.map(plain);
  }
  if (value.kvlistValue !== undefined) {
    return Object.fromEntries(
      value.kvlistValue.values.map(({ key, value }) => [key, plain(value)]),
    );
  }
  return undefined;
}

// 属性を key から値へ引ける object にする。
function attributesOf(attributes: KeyValue[]): Record<string, unknown> {
  return Object.fromEntries(
    attributes.map(({ key, value }) => [key, plain(value)]),
  );
}

// 出た 1 行を読む。1 行 1 LogsData で、LogRecord が 1 件であることも確かめる。
function parse(line: string | undefined): {
  data: LogsData;
  record: LogRecord;
  attributes: Record<string, unknown>;
} {
  expect(line).not.toBe(undefined);
  expect(line!.endsWith("\n")).toBeTruthy();
  expect(line!.indexOf("\n")).toBe(line!.length - 1);
  const data = JSON.parse(line!) as LogsData;
  expect(data.resourceLogs.length).toBe(1);
  expect(data.resourceLogs[0]?.scopeLogs.length).toBe(1);
  const records = data.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [];
  expect(records.length).toBe(1);
  const record = records[0] as LogRecord;
  return { data, record, attributes: attributesOf(record.attributes) };
}

function setup() {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    now: fixed,
  });
  return { out, logger };
}

// OTEL_SERVICE_NAME が実行する環境に在っても、既定の service.name を検査できるようにする。
delete process.env.OTEL_SERVICE_NAME;

// 環境変数を一時的に変える。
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

test("1 行に LogsData を 1 つ、その中に LogRecord を 1 件出し、行の末尾は改行", () => {
  const { out, logger } = setup();
  logger.info("始めた。");
  logger.info("続けた。");
  expect(out.length).toBe(2);
  for (const line of out) {
    expect(line.endsWith("\n")).toBeTruthy();
    parse(line);
  }
  expect(parse(out[0]).record.body.stringValue).toBe("始めた。");
  expect(parse(out[1]).record.body.stringValue).toBe("続けた。");
});

test("resource に service.name を持ち、既定は todaimori-discord-client", () => {
  const { out, logger } = setup();
  logger.info("始めた。");
  const { data } = parse(out[0]);
  expect(
    attributesOf(data.resourceLogs[0]?.resource.attributes ?? []),
  ).toStrictEqual({ "service.name": "todaimori-discord-client" });
});

test("serviceName を渡せば、service.name と scope の名前になる", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    serviceName: "別の名前",
  });
  logger.info("始めた。");
  const { data } = parse(out[0]);
  expect(data.resourceLogs[0]?.resource.attributes[0]?.value.stringValue).toBe(
    "別の名前",
  );
  expect(data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe("別の名前");
});

test("scope の名前は既定の service.name", () => {
  const { out, logger } = setup();
  logger.info("始めた。");
  expect(parse(out[0]).data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe(
    "todaimori-discord-client",
  );
});

test("環境変数 OTEL_SERVICE_NAME が在れば、service.name は serviceName より優先される", () => {
  withEnv("OTEL_SERVICE_NAME", "x", () => {
    const out: string[] = [];
    const logger = createLogger({
      out: { write: (text) => out.push(text) },
      serviceName: "引数",
    });
    logger.info("始めた。");
    const { data } = parse(out[0]);
    expect(
      attributesOf(data.resourceLogs[0]?.resource.attributes ?? []),
    ).toStrictEqual({ "service.name": "x" });
    // scope は resource ではなく、引数の名前のまま。
    expect(data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe("引数");
  });
});

test("info は severityNumber 9 と INFO、error は 17 と ERROR で、body は msg", () => {
  const { out, logger } = setup();
  logger.info("始めた。");
  logger.error("失敗した。");
  const info = parse(out[0]).record;
  const error = parse(out[1]).record;
  expect(info.severityNumber).toBe(9);
  expect(info.severityText).toBe("INFO");
  expect(info.body).toStrictEqual({ stringValue: "始めた。" });
  expect(error.severityNumber).toBe(17);
  expect(error.severityText).toBe("ERROR");
  expect(error.body).toStrictEqual({ stringValue: "失敗した。" });
});

test("timeUnixNano は now の時刻の 10 進の文字列で、observedTimeUnixNano も同じ", () => {
  const { out, logger } = setup();
  logger.info("始めた。");
  const { record } = parse(out[0]);
  const expected = String(fixed().epochNanoseconds);
  expect(record.timeUnixNano).toBe(expected);
  expect(record.observedTimeUnixNano).toBe(expected);
});

test("now を渡さなければ現在時刻を出す", () => {
  const out: string[] = [];
  const logger = createLogger({ out: { write: (text) => out.push(text) } });
  const before = Temporal.Now.instant().epochNanoseconds;
  logger.error("失敗した。");
  const after = Temporal.Now.instant().epochNanoseconds;
  const time = BigInt(parse(out[0]).record.timeUnixNano);
  expect(time >= before && time <= after).toBeTruthy();
});

test("文脈が無くても出す", () => {
  const { out, logger } = setup();
  logger.error("失敗した。");
  expect(parse(out[0]).record.attributes).toStrictEqual([]);
});

test("文字列・整数・小数・真偽値は、そのままの型で属性になる", () => {
  const { out, logger } = setup();
  logger.info("要求を処理した。", {
    "http.request.method": "GET",
    "http.response.status_code": 200,
    ratio: 1.5,
    ok: true,
  });
  const { record, attributes } = parse(out[0]);
  expect(attributes).toStrictEqual({
    "http.request.method": "GET",
    "http.response.status_code": 200,
    ratio: 1.5,
    ok: true,
  });
  const byKey = new Map(
    record.attributes.map(({ key, value }) => [key, value]),
  );
  expect(
    "stringValue" in (byKey.get("http.request.method") ?? {}),
  ).toBeTruthy();
  expect(
    "intValue" in (byKey.get("http.response.status_code") ?? {}),
  ).toBeTruthy();
  expect("doubleValue" in (byKey.get("ratio") ?? {})).toBeTruthy();
  expect("boolValue" in (byKey.get("ok") ?? {})).toBeTruthy();
});

test("NaN と Infinity は、JSON で null にならないよう文字列にする", () => {
  const { out, logger } = setup();
  logger.info("a", { nan: Number.NaN, inf: Number.POSITIVE_INFINITY });
  expect(parse(out[0]).attributes).toStrictEqual({
    nan: "NaN",
    inf: "Infinity",
  });
});

test("undefined と null は属性にしない", () => {
  const { out, logger } = setup();
  logger.info("a", { a: undefined, b: null, c: "x" });
  expect(parse(out[0]).attributes).toStrictEqual({ c: "x" });
});

test("BigInt は文字列にする", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", { big: 10n, id: "c1" });
  expect(parse(out[0]).attributes).toStrictEqual({ big: "10", id: "c1" });
});

test("object と配列の値は、util.inspect の文字列にする", () => {
  const { out, logger } = setup();
  logger.info("a", { value: { code: 1 }, list: [1, 2] });
  const { record, attributes } = parse(out[0]);
  expect(attributes.value).toBe("{ code: 1 }");
  expect(attributes.list).toBe("[ 1, 2 ]");
  const byKey = new Map(
    record.attributes.map(({ key, value }) => [key, value]),
  );
  expect("stringValue" in (byKey.get("value") ?? {})).toBeTruthy();
  expect("stringValue" in (byKey.get("list") ?? {})).toBeTruthy();
});

test("上限を超える文字列は切って印を付け、上限内の文字列は変えない", () => {
  const { out, logger } = setup();
  const exact = "z".repeat(10_000);
  logger.info("a", { exact, detail: "d".repeat(20_000), id: "s1" });
  const { attributes } = parse(out[0]);
  expect(attributes.exact).toBe(exact);
  expect(String(attributes.detail)).toMatch(
    /^d{10000}\.\.\. 10000 more characters$/,
  );
  expect(attributes.id).toBe("s1");
});

test("文脈の object を書き換えない", () => {
  const { logger } = setup();
  const failure = new Error("上", { cause: 1n });
  const context = { err: failure, big: 10n };
  logger.error("失敗した。", context);
  expect(context.err).toBe(failure);
  expect(context.big).toBe(10n);
  expect(failure.cause).toBe(1n);
  expect(Object.keys(context)).toStrictEqual(["err", "big"]);
});

test("Error は exception.type・message・stacktrace に開く", () => {
  const { out, logger } = setup();
  const failure = new TypeError("上");
  logger.error("失敗した。", { err: failure, id: "c1" });
  const { attributes } = parse(out[0]);
  expect(attributes["exception.type"]).toBe("TypeError");
  expect(attributes["exception.message"]).toBe("上");
  expect(attributes["exception.stacktrace"]).toBe(failure.stack);
  expect(attributes.id).toBe("c1");
  expect("err" in attributes).toBe(false);
});

test("err 以外の key に在る Error は、exception.* に開かず、その key の下に文字列で載せる", () => {
  const { out, logger } = setup();
  const a = Object.assign(new TypeError("a", { cause: "元" }), { code: "A" });
  const b = new RangeError("b");
  logger.error("失敗した。", { err: a, other: b });
  const { attributes } = parse(out[0]);
  expect(attributes["exception.type"]).toBe("TypeError");
  expect(attributes["exception.message"]).toBe("a");
  expect(attributes["exception.stacktrace"]).toBe(a.stack);
  expect(attributes["todaimori.exception.properties"]).toStrictEqual({
    code: "A",
  });
  expect(attributes["todaimori.exception.cause"]).toBe("元");
  expect(typeof attributes.other).toBe("string");
  expect(attributes.other).toBe("RangeError: b");
});

test("文脈の exception.* と todaimori.exception.* の key は、err から作った属性に負ける", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    "exception.message": "文脈",
    "todaimori.exception.cause": "文脈",
    err: new Error("本物"),
    id: "s1",
  });
  const { attributes } = parse(out[0]);
  expect(attributes["exception.message"]).toBe("本物");
  expect("todaimori.exception.cause" in attributes).toBe(false);
  expect(attributes.id).toBe("s1");
});

test("err が無ければ、文脈の exception.message はそのまま出る", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", { "exception.message": "文脈" });
  expect(parse(out[0]).attributes).toStrictEqual({
    "exception.message": "文脈",
  });
});

test("安全な整数の範囲を超える整数は文字列、範囲の内は intValue", () => {
  const { out, logger } = setup();
  logger.info("a", { big: 1e21, huge: 2 ** 70, max: 2 ** 53 - 1 });
  const { record } = parse(out[0]);
  const byKey = new Map(
    record.attributes.map(({ key, value }) => [key, value]),
  );
  expect(byKey.get("big")).toStrictEqual({ stringValue: "1e+21" });
  expect("stringValue" in (byKey.get("huge") ?? {})).toBeTruthy();
  expect(byKey.get("max")).toStrictEqual({ intValue: 2 ** 53 - 1 });
});

test("serviceName が空文字なら既定の名前に落ち、service.name と scope の名前が揃う", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    serviceName: "",
  });
  logger.info("始めた。");
  const { data } = parse(out[0]);
  expect(data.resourceLogs[0]?.resource.attributes[0]?.value.stringValue).toBe(
    "todaimori-discord-client",
  );
  expect(data.resourceLogs[0]?.scopeLogs[0]?.scope.name).toBe(
    "todaimori-discord-client",
  );
});

test("OTEL_SERVICE_NAME が空文字なら、serviceName に落ちる", () => {
  withEnv("OTEL_SERVICE_NAME", "", () => {
    const out: string[] = [];
    const logger = createLogger({
      out: { write: (text) => out.push(text) },
      serviceName: "引数",
    });
    logger.info("始めた。");
    expect(
      parse(out[0]).data.resourceLogs[0]?.resource.attributes[0]?.value
        .stringValue,
    ).toBe("引数");
  });
});

test("property も cause も無い Error には、todaimori.exception.* の属性を付けない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", { err: new Error("上") });
  const keys = Object.keys(parse(out[0]).attributes).sort();
  expect(keys).toStrictEqual([
    "exception.message",
    "exception.stacktrace",
    "exception.type",
  ]);
});

test("code・errno・syscall など、primitive の property は todaimori.exception.properties に載せる", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    "todaimori.conversation.id": "c1",
    err: Object.assign(new Error("書けない"), {
      code: "EPIPE",
      errno: -32,
      syscall: "write",
    }),
  });
  const { attributes } = parse(out[0]);
  expect(attributes["todaimori.conversation.id"]).toBe("c1");
  expect(attributes["todaimori.exception.properties"]).toStrictEqual({
    code: "EPIPE",
    errno: -32,
    syscall: "write",
  });
});

test("許可した 5 つの名前だけが properties に載り、ほかの名前は載らない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: Object.assign(new Error("失敗した"), {
      code: "E1",
      status: 500,
      errno: -2,
      syscall: "open",
      method: "GET",
      issues: [{ path: "a", message: "不正" }],
      detail: "本文",
      toString: "T",
    }),
  });
  expect(
    parse(out[0]).attributes["todaimori.exception.properties"],
  ).toStrictEqual({
    code: "E1",
    status: 500,
    errno: -2,
    syscall: "open",
    method: "GET",
  });
});

test("許可した名前でも、値が object・真偽値・bigint・NaN・Infinity なら載せず、載るものが無ければ属性ごと出さない", () => {
  const { out, logger } = setup();
  logger.error("a", {
    err: Object.assign(new Error("上"), {
      code: { a: 1 },
      status: true,
      errno: Number.NaN,
      syscall: Number.POSITIVE_INFINITY,
      method: 1n,
    }),
  });
  logger.error("b", {
    err: Object.assign(new Error("上"), { code: { a: 1 }, status: 404 }),
  });
  expect("todaimori.exception.properties" in parse(out[0]).attributes).toBe(
    false,
  );
  expect(
    parse(out[1]).attributes["todaimori.exception.properties"],
  ).toStrictEqual({
    status: 404,
  });
});

test("property constructor・__proto__・toString は許可した名前でないので、最上位でも載らない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: Object.assign(new Error("上"), {
      constructor: "C",
      toString: "T",
      code: "E1",
    }),
    id: "s1",
  });
  const { attributes } = parse(out[0]);
  expect(attributes["todaimori.exception.properties"]).toStrictEqual({
    code: "E1",
  });
  expect(attributes.id).toBe("s1");
});

test("property constructor を持つ cause も、cause は丸ごと消えず、許可した名前だけが載る", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new Error("outer", {
      cause: Object.assign(new Error("inner"), {
        constructor: "x",
        code: "E1",
      }),
    }),
  });
  const cause = parse(out[0]).attributes["todaimori.exception.cause"] as Record<
    string,
    unknown
  >;
  expect(cause.message).toBe("inner");
  expect(cause.properties).toStrictEqual({ code: "E1" });
});

test("property constructor を持つ errors の要素も、要素は消えず、許可した名前だけが載る", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new AggregateError(
      [Object.assign(new Error("e"), { constructor: "x", code: "E1" })],
      "まとめ",
    ),
  });
  const errors = parse(out[0]).attributes[
    "todaimori.exception.errors"
  ] as Record<string, unknown>[];
  expect(errors[0]?.message).toBe("e");
  expect(errors[0]?.properties).toStrictEqual({ code: "E1" });
});

test("cause の中と errors の中の Error にも、許可した名前の絞りが掛かる", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new AggregateError(
      [Object.assign(new Error("e"), { issues: ["x"], status: 400 })],
      "まとめ",
      {
        cause: Object.assign(new Error("c"), { detail: "d", errno: 2 }),
      },
    ),
  });
  const { attributes } = parse(out[0]);
  const cause = attributes["todaimori.exception.cause"] as Record<
    string,
    unknown
  >;
  const errors = attributes["todaimori.exception.errors"] as Record<
    string,
    unknown
  >[];
  expect(cause.properties).toStrictEqual({ errno: 2 });
  expect(errors[0]?.properties).toStrictEqual({ status: 400 });
});

test("要求の body や URL を持つ例外の property は、名前も値も行のどこにも出ない", () => {
  const { out, logger } = setup();
  const secret = {
    requestBody: { content: "SECRET-BODY" },
    url: "https://discord.com/api/v10/interactions/1/SECRET-TOKEN/callback",
    rawError: { message: "SECRET-RAW" },
    code: 50035,
  };
  logger.error("失敗した。", {
    err: new AggregateError([Object.assign(new Error("e"), secret)], "束", {
      cause: Object.assign(new Error("c"), secret),
    }),
  });
  logger.error("失敗した。", {
    err: Object.assign(new Error("a"), secret),
  });
  for (const word of ["SECRET", "requestBody", "rawError"]) {
    expect(out.join("").includes(word), word).toBe(false);
  }
  expect(
    parse(out[1]).attributes["todaimori.exception.properties"],
  ).toStrictEqual({ code: 50035 });
});

test("object の cause の中身 (headers・body) は、出た 1 行に含まれない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new Error("上", {
      cause: { headers: { authorization: "SECRET" }, body: "BODY" },
    }),
  });
  expect((out[0] ?? "").includes("SECRET")).toBe(false);
  expect((out[0] ?? "").includes("BODY")).toBe(false);
  expect(parse(out[0]).attributes["todaimori.exception.cause"]).toBe(
    "[object Object]",
  );
});

test("Error でない cause は、primitive も null も object も String の stringValue で出す", () => {
  const { out, logger } = setup();
  for (const cause of [404, true, null, { a: 1 }]) {
    logger.error("a", { err: new Error("上", { cause }) });
  }
  const values = out.map((line) => {
    const { record } = parse(line);
    return record.attributes.find(
      ({ key }) => key === "todaimori.exception.cause",
    )?.value;
  });
  expect(values).toStrictEqual([
    { stringValue: "404" },
    { stringValue: "true" },
    { stringValue: "null" },
    { stringValue: "[object Object]" },
  ]);
});

test("cause の無い Error には todaimori.exception.cause を付けない", () => {
  const { out, logger } = setup();
  logger.error("a", { err: new Error("上") });
  expect("todaimori.exception.cause" in parse(out[0]).attributes).toBe(false);
});

test("errors の Error でない要素は、文字列で載せる", () => {
  const { out, logger } = setup();
  logger.error("a", {
    err: new AggregateError([1, null, { a: 1 }, new Error("e")], "まとめ"),
  });
  const { record } = parse(out[0]);
  const errors = record.attributes.find(
    ({ key }) => key === "todaimori.exception.errors",
  )?.value.arrayValue?.values;
  expect(errors?.slice(0, 3)).toStrictEqual([
    { stringValue: "1" },
    { stringValue: "null" },
    { stringValue: "[object Object]" },
  ]);
  expect(errors?.[3]?.kvlistValue).not.toBe(undefined);
});

test("AggregateError でない Error の errors property は、許可した名前でないので properties に載らない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: Object.assign(new Error("validation failed"), {
      errors: [{ path: "x" }],
    }),
  });
  const { attributes } = parse(out[0]);
  expect("todaimori.exception.properties" in attributes).toBe(false);
  expect("todaimori.exception.errors" in attributes).toBe(false);
});

test("cause が Error なら type・message・stacktrace を持つ map で、cause の cause も同じ形", () => {
  const { out, logger } = setup();
  const root = new RangeError("根本");
  const middle = Object.assign(new TypeError("中", { cause: root }), {
    code: "E1",
  });
  logger.error("失敗した。", { err: new Error("上", { cause: middle }) });
  const { attributes } = parse(out[0]);
  const cause = attributes["todaimori.exception.cause"] as Record<
    string,
    unknown
  >;
  expect(cause.type).toBe("TypeError");
  expect(cause.message).toBe("中");
  expect(cause.stacktrace).toBe(middle.stack);
  expect(cause.properties).toStrictEqual({ code: "E1" });
  const inner = cause.cause as Record<string, unknown>;
  expect(inner.type).toBe("RangeError");
  expect(inner.message).toBe("根本");
  expect("cause" in inner).toBe(false);
  expect("properties" in inner).toBe(false);
});

test("cause の連鎖は、段数の上限の内なら Error として開く", () => {
  const { out, logger } = setup();
  let failure = new Error("根本");
  for (let i = 0; i < 4; i += 1) {
    failure = new Error(`上 ${i}`, { cause: failure });
  }
  logger.error("失敗した。", { err: failure });
  const { attributes } = parse(out[0]);
  const messages: unknown[] = [attributes["exception.message"]];
  let node = attributes["todaimori.exception.cause"];
  while (typeof node === "object" && node !== null) {
    const map = node as Record<string, unknown>;
    messages.push(map.message);
    node = map.cause;
  }
  expect(messages).toStrictEqual(["上 3", "上 2", "上 1", "上 0", "根本"]);
});

test("cause の連鎖が段数の上限を超えたら、超えた Error は文字列で残す", () => {
  const { out, logger } = setup();
  let failure = new Error("根本");
  for (let i = 0; i < 20; i += 1) {
    failure = new Error(`上 ${i}`, { cause: failure });
  }
  logger.error("失敗した。", { err: failure });
  let node = parse(out[0]).attributes["todaimori.exception.cause"];
  let opened = 0;
  while (typeof node === "object" && node !== null) {
    opened += 1;
    node = (node as Record<string, unknown>).cause;
  }
  // 最上位の cause から数えて 5 段を開く。その先は 1 つの文字列で、打ち切った位置の Error の表示になる。
  expect(opened).toBe(5);
  expect(typeof node).toBe("string");
  expect(String(node)).toMatch(/^Error: 上 \d+$/);
});

test("cause が Error でなければ、String の文字列で載せる", () => {
  const { out, logger } = setup();
  logger.error("a", { err: new Error("上", { cause: "文字列" }) });
  logger.error("b", { err: new Error("上", { cause: { code: 1 } }) });
  expect(parse(out[0]).attributes["todaimori.exception.cause"]).toBe("文字列");
  expect(parse(out[1]).attributes["todaimori.exception.cause"]).toBe(
    "[object Object]",
  );
});

test("cause が自分を指す循環でも終わる", () => {
  const { out, logger } = setup();
  const loop = new Error("輪");
  loop.cause = loop;
  logger.error("失敗した。", { err: loop, id: "s1" });
  const { attributes } = parse(out[0]);
  expect(attributes["exception.message"]).toBe("輪");
  expect(attributes.id).toBe("s1");
});

test("AggregateError は errors の中の Error を開く", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new AggregateError(
      [new Error("a"), new TypeError("b"), "c"],
      "まとめ",
    ),
  });
  const { attributes } = parse(out[0]);
  expect(attributes["exception.type"]).toBe("AggregateError");
  const errors = attributes["todaimori.exception.errors"] as Record<
    string,
    unknown
  >[];
  expect(errors.length).toBe(3);
  expect(errors[0]?.message).toBe("a");
  expect(errors[1]?.type).toBe("TypeError");
  expect(typeof errors[1]?.stacktrace).toBe("string");
  expect(errors[2] as unknown).toBe("c");
});

test("AggregateError の errors が個数の上限を超えたら、残りは個数だけを文字列で残す", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new AggregateError(
      Array.from({ length: 25 }, (_, i) => new Error(`e${i}`)),
      "まとめ",
    ),
  });
  const errors = parse(out[0]).attributes[
    "todaimori.exception.errors"
  ] as Record<string, unknown>[];
  expect(errors.length).toBe(11);
  expect(errors[9]?.message).toBe("e9");
  expect(errors[10] as unknown).toBe("... 15 more errors");
});

test("AggregateError の errors が個数の上限ちょうどなら、個数の文字列を足さない", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    err: new AggregateError(
      Array.from({ length: 10 }, (_, i) => new Error(`e${i}`)),
      "まとめ",
    ),
  });
  const errors = parse(out[0]).attributes[
    "todaimori.exception.errors"
  ] as Record<string, unknown>[];
  expect(errors.length).toBe(10);
  expect(errors[9]?.message).toBe("e9");
});

test("Error でない値が err として渡されたら、exception.message に入れる", () => {
  const { out, logger } = setup();
  logger.error("a", { err: "文字列" });
  logger.error("b", { err: { code: 1 } });
  logger.error("c", { err: undefined });
  expect(parse(out[0]).attributes).toStrictEqual({
    "exception.message": "文字列",
  });
  expect(parse(out[1]).attributes).toStrictEqual({
    "exception.message": "[object Object]",
  });
  expect(parse(out[2]).attributes).toStrictEqual({
    "exception.message": "undefined",
  });
});

test("err に数値を渡すと、exception.message が文字列で出る", () => {
  const { out, logger } = setup();
  logger.error("a", { err: 42 });
  const { record } = parse(out[0]);
  expect(
    record.attributes.find(({ key }) => key === "exception.message")?.value,
  ).toStrictEqual({ stringValue: "42" });
});

test("object や配列の中の Error は、文字列にして載せる", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", { results: [{ reason: new Error("中") }] });
  const { attributes } = parse(out[0]);
  expect(String(attributes.results)).toMatch(/Error: 中/);
  expect("exception.type" in attributes).toBe(false);
});

test("上限を超える message・stack と、Error の property・文字列の cause も切る", () => {
  const { out, logger } = setup();
  const failure = Object.assign(
    new Error("m".repeat(3_000_000), { cause: "x".repeat(20_000) }),
    { code: "y".repeat(20_000) },
  );
  failure.stack = "s".repeat(50_000);
  logger.error("失敗した。", { err: failure, id: "s1" });
  expect((out[0] ?? "").length).toBeLessThan(60_000);
  const { attributes } = parse(out[0]);
  expect(String(attributes["exception.message"])).toMatch(
    /^m{10000}\.\.\. 2990000 more characters$/,
  );
  expect(String(attributes["exception.stacktrace"])).toMatch(
    /^s{10000}\.\.\. 40000 more characters$/,
  );
  expect(String(attributes["todaimori.exception.cause"])).toMatch(
    /more characters$/,
  );
  expect(
    String(
      (attributes["todaimori.exception.properties"] as { code: string }).code,
    ),
  ).toMatch(/more characters$/);
  expect(attributes.id).toBe("s1");
});

test("循環する object は文字列にし、ほかの key は出る", () => {
  const { out, logger } = setup();
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  logger.error("失敗した。", { circular, id: "s1" });
  const { attributes } = parse(out[0]);
  expect(String(attributes.circular)).toMatch(/Circular/);
  expect(attributes.id).toBe("s1");
});

test("getter が投げる object は、getter を呼ばずに文字列にする", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    value: {
      get id(): string {
        throw new Error("読めない");
      },
    },
    id: "s1",
  });
  const { attributes } = parse(out[0]);
  expect(String(attributes.value)).toMatch(/Getter/);
  expect(attributes.id).toBe("s1");
});

test("文脈の読み取りか文字列化が投げたら、属性の無い行を出し、logger は投げず、次の行は出る", () => {
  const { out, logger } = setup();
  const fail = (): never => {
    throw new Error("読めない");
  };
  const proxy = new Proxy(
    {},
    { get: fail, ownKeys: fail, getPrototypeOf: fail },
  );
  const failure = Object.defineProperty(new Error("上"), "code", {
    enumerable: true,
    get: fail,
  });
  const contexts: Record<string, unknown>[] = [
    {
      get id(): string {
        return fail();
      },
    },
    proxy as Record<string, unknown>,
    { value: proxy },
    { value: { [inspect.custom]: fail } },
    { err: Object.create(null) },
    { err: failure },
  ];
  for (const context of contexts) {
    expect(() => logger.error("失敗した。", context)).not.toThrow();
  }
  logger.error("続けた。", { id: "s1" });
  expect(out.length).toBe(contexts.length + 1);
  for (const line of out.slice(0, -1)) {
    const { record } = parse(line);
    expect(record.severityText).toBe("ERROR");
    expect(record.body.stringValue).toBe("失敗した。");
    expect(record.attributes).toStrictEqual([]);
  }
  expect(parse(out.at(-1)).attributes).toStrictEqual({ id: "s1" });
});

test("出し直した行の write が失敗しても、呼び出し元へ投げない", () => {
  let writes = 0;
  const logger = createLogger({
    out: {
      write() {
        writes += 1;
        throw new Error("out");
      },
    },
    now: fixed,
  });
  expect(() =>
    logger.error("失敗した。", { err: Object.create(null) }),
  ).not.toThrow();
  expect(writes).toBe(1);
});

test("大きな object の後ろに在る id の key も、そのまま出る", () => {
  const { out, logger } = setup();
  let node: Record<string, unknown> = { leaf: "x" };
  for (let level = 0; level < 30; level += 1) {
    node = { a: node, b: node, c: node };
  }
  logger.error("失敗した。", { shared: node, id: "s1" });
  const { attributes } = parse(out[0]);
  expect(attributes.id).toBe("s1");
  expect(String(attributes.shared).length).toBeLessThanOrEqual(4_100);
});

test("大きな Buffer は、長さが上限に収まる文字列にし、後ろの key も出る", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    body: Buffer.alloc(50 * 1024 * 1024, 1),
    id: "s1",
  });
  const { attributes } = parse(out[0]);
  expect(String(attributes.body).length).toBeLessThan(1_000);
  expect(attributes.id).toBe("s1");
});

test("大きな配列と型付き配列は、先頭の要素と残りの個数だけを文字列にする", () => {
  const { out, logger } = setup();
  logger.error("失敗した。", {
    items: Array.from({ length: 1_000_000 }, () => 1),
    typed: new Float64Array(5_000_000),
    id: "s1",
  });
  const { attributes } = parse(out[0]);
  expect(String(attributes.items)).toMatch(/999980 more items/);
  expect(String(attributes.typed)).toMatch(/4999980 more items/);
  expect(attributes.id).toBe("s1");
});

test("key の多い object は、文字列の長さの上限で切り、切ったことを印で残す", () => {
  const { out, logger } = setup();
  const wide = Object.fromEntries(
    Array.from({ length: 100_000 }, (_, i) => [`k${i}`, i]),
  );
  logger.error("失敗した。", { wide, id: "s1" });
  const { attributes } = parse(out[0]);
  expect(String(attributes.wide).length).toBeLessThan(4_100);
  expect(String(attributes.wide)).toMatch(/\.\.\. \d+ more characters$/);
  expect(attributes.id).toBe("s1");
});

test("自身の key __proto__ が在っても投げず、ほかの key は出る", () => {
  const { out, logger } = setup();
  logger.error(
    "失敗した。",
    JSON.parse('{"__proto__":"1","id":"x"}') as Record<string, unknown>,
  );
  expect(parse(out[0]).attributes.id).toBe("x");
  // Error の property の key が __proto__ でも、同じ。
  logger.error("失敗した。", {
    err: Object.assign(
      new Error("上"),
      JSON.parse('{"__proto__":"1","code":"E"}') as Record<string, unknown>,
    ),
  });
  const { attributes } = parse(out[1]);
  expect(attributes["exception.message"]).toBe("上");
  expect(
    (attributes["todaimori.exception.properties"] as { code: string }).code,
  ).toBe("E");
});

test("write が投げても、呼び出し元へ投げない", () => {
  const logger = createLogger({
    out: {
      write() {
        throw new Error("out");
      },
    },
    now: fixed,
  });
  expect(() => logger.error("失敗した。")).not.toThrow();
  expect(() => logger.info("始めた。")).not.toThrow();
});

test("now が投げても、呼び出し元へ投げず、1 行は出る", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    now: () => {
      throw new Error("時刻");
    },
  });
  expect(() => logger.error("失敗した。")).not.toThrow();
  expect(parse(out[0]).record.body.stringValue).toBe("失敗した。");
});

test("出力が error event を出しても、未捕捉の例外にならない", () => {
  const emitter = new EventEmitter();
  const output = {
    write: () => true,
    on: (event: "error", listener: (err: unknown) => void) =>
      emitter.on(event, listener),
  };
  const logger = createLogger({ out: output, now: fixed });
  logger.error("失敗した。");
  expect(() => emitter.emit("error", new Error("write EPIPE"))).not.toThrow();
  // listener は 1 つだけ。
  expect(emitter.listenerCount("error")).toBe(1);
});

test("on が投げる出力でも、logger は作れて出力する", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: {
      write: (text) => out.push(text),
      on() {
        throw new Error("on");
      },
    },
    now: fixed,
  });
  logger.info("始めた。");
  expect(out.length).toBe(1);
});

test("cause が undefined の Error には todaimori.exception.cause を付けず、null は文字列で残す", () => {
  const { out, logger } = setup();
  logger.error("a", { err: new Error("x", { cause: undefined }) });
  logger.error("b", { err: new Error("x", { cause: null }) });
  expect("todaimori.exception.cause" in parse(out[0]).attributes).toBe(false);
  expect(parse(out[1]).attributes["todaimori.exception.cause"]).toBe("null");
});

test("err が undefined か null なら、文字列を exception.message に出し、文脈の側は捨てる", () => {
  const { out, logger } = setup();
  logger.error("a", { "exception.message": "ctx", err: undefined });
  logger.error("b", { "exception.message": "ctx", err: null });
  logger.error("c", { "exception.message": "ctx", err: new Error("real") });
  expect(parse(out[0]).attributes["exception.message"]).toBe("undefined");
  expect(parse(out[1]).attributes["exception.message"]).toBe("null");
  expect(parse(out[2]).attributes["exception.message"]).toBe("real");
});

test("warn は severityNumber 13 と WARN、debug は 5 と DEBUG で出る", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    level: "DEBUG",
    now: fixed,
  });
  logger.warn("a");
  logger.debug("b");
  expect(
    out.map((line) => [
      parse(line).record.severityNumber,
      parse(line).record.severityText,
    ]),
  ).toStrictEqual([
    [13, "WARN"],
    [5, "DEBUG"],
  ]);
});

test("ログレベルを指定しなければ INFO が下限になる", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    now: fixed,
  });
  logger.debug("a");
  logger.info("b");
  expect(out.map((line) => parse(line).record.severityText)).toStrictEqual([
    "INFO",
  ]);
});

test("下限より低いログレベルは出さず、下限以上は出す", () => {
  const expected: Record<LogLevel, string[]> = {
    ERROR: ["ERROR"],
    WARN: ["ERROR", "WARN"],
    INFO: ["ERROR", "WARN", "INFO"],
    DEBUG: ["ERROR", "WARN", "INFO", "DEBUG"],
  };
  for (const level of LOG_LEVELS) {
    const out: string[] = [];
    const logger = createLogger({
      out: { write: (text) => out.push(text) },
      level,
      now: fixed,
    });
    logger.error("m");
    logger.warn("m");
    logger.info("m");
    logger.debug("m");
    expect(
      out.map((line) => parse(line).record.severityText),
      level,
    ).toStrictEqual(expected[level]);
  }
});

test("文脈の関数は、出るログレベルでは 1 回呼び、返した値を属性にする", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    now: fixed,
  });
  let called = 0;
  const context = () => {
    called += 1;
    return { key: "value" };
  };

  logger.info("m", context);
  logger.info("m", { key: "value" });

  expect(called).toBe(1);
  expect(out[0]).toBe(out[1]!);
});

test("文脈の関数は、出ないログレベルでは呼ばない", () => {
  const out: string[] = [];
  const logger = createLogger({ out: { write: (text) => out.push(text) } });
  let called = 0;

  logger.debug("m", () => {
    called += 1;
    return {};
  });

  expect(called).toBe(0);
  expect(out).toStrictEqual([]);
});

test("文脈の関数が投げた行は、属性を付けずに msg とログレベルだけで出す", () => {
  const out: string[] = [];
  const logger = createLogger({
    out: { write: (text) => out.push(text) },
    now: fixed,
  });

  logger.info("m", () => {
    throw new Error("組み立ての失敗");
  });
  logger.info("m");

  expect(out.length).toBe(2);
  expect(out[0]).toBe(out[1]!);
});

test("標準出力の読み手が閉じても、プロセスは落ちない", async () => {
  const loggerUrl = new URL("./logging.ts", import.meta.url).href;
  const script = `
    import { createLogger } from ${JSON.stringify(loggerUrl)};
    const logger = createLogger({ out: process.stdout });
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
