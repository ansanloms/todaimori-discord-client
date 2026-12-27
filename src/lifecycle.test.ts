import { inspect } from "node:util";
import { expect, jest, mock, onTestFinished, test } from "bun:test";
import { createLifecycle } from "./lifecycle.ts";
import { recordingLogger } from "./testing/logger.ts";
import { flushMicrotasks as flush } from "./testing/flush.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function nextMacrotask() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function setup(
  loginGraceMs?: number,
  extra: {
    drain?: () => Promise<void>;
    close?: () => Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  // 出力された行を記録する。
  const logger = recordingLogger();
  const { lines } = logger;
  const loginDeferred = deferred();
  const lifecycle = createLifecycle({
    login: () => {
      calls.push("login");
      return loginDeferred.promise;
    },
    subscribe: () => {
      calls.push("subscribe");
      return {
        close: async () => {
          calls.push("close");
          await extra.close?.();
        },
      };
    },
    drain:
      extra.drain === undefined
        ? undefined
        : async () => {
            calls.push("drain");
            await extra.drain?.();
          },
    destroy: async () => {
      calls.push("destroy");
    },
    logger,
    loginGraceMs,
  });
  return { calls, lines, loginDeferred, lifecycle };
}

test("通常は login、subscribe の順に呼び、shutdown で close と destroy を呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;
  expect(calls).toStrictEqual(["login", "subscribe"]);

  await lifecycle.shutdown();
  expect(calls.slice(2)).toStrictEqual(["close", "destroy"]);
});

test("drain を渡すと、shutdown は close、drain、destroy の順に呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup(undefined, {
    drain: async () => {},
  });
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;

  await lifecycle.shutdown();
  expect(calls).toStrictEqual([
    "login",
    "subscribe",
    "close",
    "drain",
    "destroy",
  ]);
});

test("drain が終わるまで destroy を呼ばない", async () => {
  const draining = deferred();
  const { calls, loginDeferred, lifecycle } = setup(undefined, {
    drain: () => draining.promise,
  });
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;

  const stopped = lifecycle.shutdown();
  await flush();
  expect(calls).toStrictEqual(["login", "subscribe", "close", "drain"]);

  draining.resolve();
  await stopped;
  expect(calls).toStrictEqual([
    "login",
    "subscribe",
    "close",
    "drain",
    "destroy",
  ]);
});

test("close が reject しても drain と destroy が順に呼ばれ、shutdown は reject する", async () => {
  const { calls, loginDeferred, lifecycle } = setup(undefined, {
    close: async () => {
      throw new Error("boom");
    },
    drain: async () => {},
  });
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;

  await expect(lifecycle.shutdown()).rejects.toThrow(/boom/);
  expect(calls).toStrictEqual([
    "login",
    "subscribe",
    "close",
    "drain",
    "destroy",
  ]);
});

test("購読が無い終了 (login の前) でも、drain の後に destroy が呼ばれる", async () => {
  const { calls, lifecycle } = setup(undefined, { drain: async () => {} });
  await lifecycle.shutdown();
  expect(calls).toStrictEqual(["drain", "destroy"]);
});

test("login の最中の shutdown は login の決着まで destroy を呼ばず、subscribe もしない", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  expect(calls).toStrictEqual(["login"]);

  loginDeferred.resolve();
  await started;
  await stopped;
  expect(calls).toStrictEqual(["login", "destroy"]);
});

test("login の最中の shutdown で login が reject しても、start だけが reject し destroy は呼ばれる", async () => {
  const unhandled = mock();
  process.on("unhandledRejection", unhandled);
  try {
    const { calls, lines, loginDeferred, lifecycle } = setup();
    const started = lifecycle.start();
    const startedResult = expect(started).rejects.toThrow(/boom/);
    const stopped = lifecycle.shutdown();
    await flush();
    expect(calls).toStrictEqual(["login"]);

    loginDeferred.reject(new Error("boom"));
    await startedResult;
    await stopped;
    await flush();
    expect(calls).toStrictEqual(["login", "destroy"]);
    expect(lines.some((log) => log.level === "warn")).toBe(false);
    await nextMacrotask();
    expect(unhandled.mock.calls.length).toBe(0);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("login が同期に throw したら start は reject し、shutdown は待たずに destroy を呼ぶ", async () => {
  const calls: string[] = [];
  const logger = recordingLogger();
  const lifecycle = createLifecycle({
    login: () => {
      throw new Error("sync");
    },
    subscribe: () => ({ close: async () => {} }),
    destroy: async () => {
      calls.push("destroy");
    },
    logger,
  });

  await expect(lifecycle.start()).rejects.toThrow(/sync/);
  await lifecycle.shutdown();
  expect(calls).toStrictEqual(["destroy"]);
});

test("login が失敗したら start は reject し、subscribe は呼ばれず、shutdown は destroy を呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  loginDeferred.reject(new Error("boom"));
  await expect(started).rejects.toThrow(/boom/);
  expect(calls).toStrictEqual(["login"]);

  await lifecycle.shutdown();
  expect(calls).toStrictEqual(["login", "destroy"]);
});

test("shutdown を 2 回呼んでも destroy は 1 回だけ呼ばれる", async () => {
  const { calls, lifecycle } = setup();
  const first = lifecycle.shutdown();
  const second = lifecycle.shutdown();
  await Promise.all([first, second]);
  expect(calls).toStrictEqual(["destroy"]);
});

test("start の前の shutdown は destroy だけを呼び、その後の start は login を呼ばない", async () => {
  const { calls, lifecycle } = setup();
  await lifecycle.shutdown();
  expect(calls).toStrictEqual(["destroy"]);

  await lifecycle.start();
  expect(calls).toStrictEqual(["destroy"]);
});

test("login が上限まで決着しなければ、上限を過ぎてから destroy を呼び、shutdown が解決する", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const { calls, lines, lifecycle } = setup(1000);
  void lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  jest.advanceTimersByTime(999);
  await flush();
  expect(calls).toStrictEqual(["login"]);

  jest.advanceTimersByTime(1);
  await stopped;
  expect(calls).toStrictEqual(["login", "destroy"]);
  const warns = lines.filter((log) => log.level === "warn");
  expect(warns.length).toBe(1);
  expect(warns[0]?.msg).toBe("login が決着しないまま終了処理を進める。");
});

test("上限を過ぎた後に login が resolve しても、subscribe は呼ばれない", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const { calls, loginDeferred, lifecycle } = setup(1000);
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  jest.advanceTimersByTime(1000);
  await stopped;

  loginDeferred.resolve();
  await started;
  expect(calls).toStrictEqual(["login", "destroy"]);
});

test("上限を過ぎた後に login が reject しても、unhandledRejection は起きない", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const unhandled = mock();
  process.on("unhandledRejection", unhandled);
  try {
    const { loginDeferred, lifecycle } = setup(1000);
    const started = lifecycle.start();
    const startedResult = expect(started).rejects.toThrow(/boom/);
    const stopped = lifecycle.shutdown();
    await flush();
    jest.advanceTimersByTime(1000);
    await stopped;

    loginDeferred.reject(new Error("boom"));
    await startedResult;
    await nextMacrotask();
    expect(unhandled.mock.calls.length).toBe(0);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("login が上限より先に決着したら、タイマーは残らず警告も出ない", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const { calls, lines, loginDeferred, lifecycle } = setup(1000);
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  loginDeferred.resolve();
  await started;
  await stopped;
  expect(calls).toStrictEqual(["login", "destroy"]);

  jest.advanceTimersByTime(10_000);
  await flush();
  expect(calls).toStrictEqual(["login", "destroy"]);
  expect(lines.some((log) => log.level === "warn")).toBe(false);
});

test("close と destroy が両方失敗したら、close の例外で reject し、destroy の例外を error ログに残す", async () => {
  const closeError = new Error("close failed");
  const destroyError = new Error("destroy failed");
  const logger = recordingLogger();
  const { lines } = logger;
  const lifecycle = createLifecycle({
    login: async () => {},
    subscribe: () => ({
      close: async () => {
        throw closeError;
      },
    }),
    destroy: async () => {
      throw destroyError;
    },
    logger,
  });
  await lifecycle.start();
  const error = await lifecycle.shutdown().then(
    () => expect.unreachable(),
    (e: unknown) => e,
  );

  expect(error).toBe(closeError);

  const errors = lines.filter((log) => log.level === "error");
  expect(errors.length).toBe(1);
  expect(errors[0]?.msg).toBe("終了処理の後続の手順が失敗した。");
  expect(inspect(errors[0], { depth: Infinity })).toMatch(/destroy failed/);
});
