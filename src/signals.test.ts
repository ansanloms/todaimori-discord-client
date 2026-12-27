import { expect, test } from "bun:test";
import { handleSignals } from "./signals.ts";
import { recordingLogger } from "./testing/logger.ts";

type Signal = "SIGINT" | "SIGTERM";

function setup() {
  const listeners = new Map<Signal, () => void>();
  const calls = { shutdown: 0, exit: [] as number[] };
  const clock = { now: 5_000 };
  const logger = recordingLogger();
  const { linesOf } = logger;
  handleSignals({
    shutdown: () => {
      calls.shutdown += 1;
    },
    logger,
    emitter: {
      on: (signal, listener) => {
        listeners.set(signal, listener);
      },
    },
    now: () => clock.now,
    exit: (code) => {
      calls.exit.push(code);
    },
  });
  // 前のシグナルから ms 経ってから届ける。
  const send = (signal: Signal, ms = 0) => {
    clock.now += ms;
    listeners.get(signal)?.();
  };
  return { calls, send, linesOf };
}

test("最初のシグナルで shutdown を 1 回呼び、exit は呼ばない", () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const { calls, send } = setup();
    send(signal);
    expect(calls).toStrictEqual({ shutdown: 1, exit: [] });
  }
});

test("最初のシグナルから 1000ms 以内のシグナルは、種類を問わず無視する", () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const { calls, send, linesOf } = setup();
    send("SIGINT");
    send(signal, 1);
    expect(calls).toStrictEqual({ shutdown: 1, exit: [] });
    expect(linesOf("warn")).toStrictEqual([]);
  }
});

test("ちょうど 1000ms のシグナルは無視する", () => {
  const { calls, send } = setup();
  send("SIGINT");
  send("SIGINT", 1000);
  expect(calls).toStrictEqual({ shutdown: 1, exit: [] });
});

test("1000ms より後のシグナルは、警告を出して届いた種類の終了コードで exit する", () => {
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    const { calls, send, linesOf } = setup();
    send("SIGINT");
    send(signal, 1001);
    expect(calls).toStrictEqual({ shutdown: 1, exit: [code] });
    expect(linesOf("warn").length).toBe(1);
  }
});

test("無視したシグナルは、1000ms の起点を延ばさない", () => {
  const { calls, send } = setup();
  send("SIGINT");
  send("SIGINT", 600);
  send("SIGINT", 600);
  expect(calls).toStrictEqual({ shutdown: 1, exit: [130] });
});
