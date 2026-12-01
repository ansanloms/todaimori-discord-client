import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { createLogger, LOG_LEVELS, type LogLevel } from "./logger.ts";

const FIXED = new Date("2026-12-01T00:00:00.000Z");

function setup(level: LogLevel) {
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

const parsed = (lines: string[]) =>
  lines.map((line) => JSON.parse(line) as Record<string, unknown>);

test("下限より低い水準は出さず、下限以上は出す", () => {
  const expected: Record<LogLevel, string[]> = {
    error: ["error"],
    warn: ["error", "warn"],
    info: ["error", "warn", "info"],
    debug: ["error", "warn", "info", "debug"],
  };
  for (const level of LOG_LEVELS) {
    const { lines, logger } = setup(level);
    logger.error("m");
    logger.warn("m");
    logger.info("m");
    logger.debug("m");

    assert.deepEqual(
      parsed(lines).map((l) => l.level),
      expected[level],
      level,
    );
  }
});

test("1 回の呼び出しで JSON の 1 行が出て、time・level・msg を持つ", () => {
  const { lines, logger } = setup("info");
  logger.info("hello", { a: 1 });

  assert.equal(lines.length, 1);
  assert.ok(!lines[0]?.includes("\n"));
  assert.deepEqual(JSON.parse(lines[0] ?? ""), {
    time: FIXED.toISOString(),
    level: "info",
    msg: "hello",
    a: 1,
  });
  assert.deepEqual(Object.keys(JSON.parse(lines[0] ?? "")), [
    "time",
    "level",
    "msg",
    "a",
  ]);
});

test("子の項目と呼び出しの項目が合わさり、同じ名前は呼び出しが勝つ", () => {
  const { lines, logger } = setup("info");
  logger.child({ a: 1, b: 2 }).info("m", { b: 3, c: 4 });

  const line = parsed(lines)[0];
  assert.equal(line?.a, 1);
  assert.equal(line?.b, 3);
  assert.equal(line?.c, 4);
});

test("time・level・msg は項目で上書きできない", () => {
  const { lines, logger } = setup("info");
  logger.child({ msg: "child" }).info("m", { time: "x", level: "debug" });

  const line = parsed(lines)[0];
  assert.equal(line?.time, FIXED.toISOString());
  assert.equal(line?.level, "info");
  assert.equal(line?.msg, "m");
});

test("子の子は親の項目を継ぎ、子を作っても親の出力は変わらない", () => {
  const { lines, logger } = setup("info");
  const child = logger.child({ a: 1 });
  const grandchild = child.child({ b: 2 });
  grandchild.info("g");
  logger.info("p");

  const [g, p] = parsed(lines);
  assert.equal(g?.a, 1);
  assert.equal(g?.b, 2);
  assert.equal(p?.a, undefined);
  assert.equal(p?.b, undefined);
});

test("Error は name・message・stack に変換する", () => {
  const { lines, logger } = setup("info");
  logger.info("m", { cause: new RangeError("boom") });

  const value = parsed(lines)[0]?.cause as Record<string, unknown>;
  assert.equal(value.name, "RangeError");
  assert.equal(value.message, "boom");
  assert.equal(typeof value.stack, "string");
});

test("code と status は文字列か数値のときだけ出す", () => {
  const { lines, logger } = setup("info");
  const ok = Object.assign(new Error("a"), { code: "E_X", status: 500 });
  const ng = Object.assign(new Error("b"), {
    code: { nested: true },
    status: null,
  });
  logger.info("m", { ok, ng });

  const line = parsed(lines)[0] as Record<string, Record<string, unknown>>;
  assert.equal(line.ok?.code, "E_X");
  assert.equal(line.ok?.status, 500);
  assert.ok(!("code" in (line.ng ?? {})));
  assert.ok(!("status" in (line.ng ?? {})));
});

test("ほかの property は出さない", () => {
  const { lines, logger } = setup("info");
  const error = Object.assign(new Error("a"), {
    body: "secret",
    headers: { authorization: "secret" },
  });
  logger.info("m", { err: error });

  const value = parsed(lines)[0]?.err as Record<string, unknown>;
  assert.deepEqual(Object.keys(value).sort(), ["message", "name", "stack"]);
  assert.ok(!lines[0]?.includes("secret"));
});

test("cause が Error なら whitelist の項目で出し、ほかの property は出さない", () => {
  const { lines, logger } = setup("info");
  const cause = Object.assign(new Error("inner"), {
    code: "ENOTFOUND",
    requestBody: "secret",
  });
  logger.info("m", { err: new Error("outer", { cause }) });

  const err = parsed(lines)[0]?.err as Record<string, unknown>;
  const out = err.cause as Record<string, unknown>;
  assert.deepEqual(Object.keys(out).sort(), [
    "code",
    "message",
    "name",
    "stack",
  ]);
  assert.equal(out.code, "ENOTFOUND");
  assert.equal(out.message, "inner");
  assert.ok(!lines[0]?.includes("secret"));
});

test("cause の cause も出すが、深さ 3 を超えるものは出さない", () => {
  const { lines, logger } = setup("info");
  let error = new Error("d4");
  for (const name of ["d3", "d2", "d1", "d0"]) {
    error = new Error(name, { cause: error });
  }
  logger.info("m", { err: error });

  let node = parsed(lines)[0]?.err as Record<string, unknown>;
  const messages: unknown[] = [node.message];
  while (node.cause !== undefined) {
    node = node.cause as Record<string, unknown>;
    messages.push(node.message);
  }
  assert.deepEqual(messages, ["d0", "d1", "d2", "d3"]);
  assert.ok(!lines[0]?.includes("d4"));
});

test("Error でない cause は出さない", () => {
  const { lines, logger } = setup("info");
  logger.info("m", {
    a: new Error("a", { cause: "text" }),
    b: new Error("b", { cause: { message: "obj" } }),
  });

  const line = parsed(lines)[0] as Record<string, Record<string, unknown>>;
  assert.ok(!("cause" in (line.a ?? {})));
  assert.ok(!("cause" in (line.b ?? {})));
});

test("循環する cause でも投げず、1 行が出る", () => {
  const { lines, logger } = setup("info");
  const a = new Error("a");
  const b = new Error("b", { cause: a });
  a.cause = b;
  logger.info("m", { err: a });

  assert.equal(lines.length, 1);
  assert.equal(parsed(lines)[0]?.logError, undefined);
});

test("既定の出力先でロガーを作ると stdout の error を受け、何度作っても listener は 1 つしか増えない", () => {
  const before = process.stdout.listenerCount("error");
  createLogger({ level: "error" });
  createLogger({ level: "error" });
  createLogger({ level: "error" });

  const after = process.stdout.listenerCount("error");
  assert.ok(after - before <= 1);
});

test("標準出力の読み手が閉じても、プロセスは落ちない", async () => {
  const loggerUrl = new URL("./logger.ts", import.meta.url).href;
  const script = `
    import { createLogger } from ${JSON.stringify(loggerUrl)};
    const logger = createLogger({ level: "info" });
    for (let i = 0; i < 20000; i++) {
      logger.info("line", { i, pad: "x".repeat(200) });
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

  assert.ok(!stderr.includes("Unhandled 'error' event"), stderr);
  assert.equal(signal, null);
  assert.equal(code, 0, stderr);
});

test("err に Error でない値を渡すと message に文字列が入る", () => {
  const { lines, logger } = setup("info");
  logger.info("m", { err: "oops" });
  logger.info("m", { err: 42 });

  const [a, b] = parsed(lines);
  assert.deepEqual(a?.err, { message: "oops" });
  assert.deepEqual(b?.err, { message: "42" });
});

test("直列化できない項目を渡しても投げず、logError を持つ行が出る", () => {
  const { lines, logger } = setup("info");
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  assert.doesNotThrow(() => {
    logger.info("circ", { circular });
    logger.info("big", { n: 1n });
  });

  const [a, b] = parsed(lines);
  assert.equal(a?.msg, "circ");
  assert.equal(typeof a?.logError, "string");
  assert.equal(b?.msg, "big");
  assert.equal(typeof b?.logError, "string");
  assert.equal(a?.circular, undefined);
});
