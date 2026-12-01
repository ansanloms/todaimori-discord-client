import assert from "node:assert/strict";
import { test } from "node:test";
import { createLifecycle } from "./lifecycle.ts";
import { collectingLogger } from "./testing/logs.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// マイクロタスクを十分に進める。実時間には頼らない。
async function flush() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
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
  const { logger, logs } = collectingLogger();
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
  return { calls, logs, loginDeferred, lifecycle };
}

test("通常は login、subscribe の順に呼び、shutdown で close と destroy を呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;
  assert.deepEqual(calls, ["login", "subscribe"]);

  await lifecycle.shutdown();
  assert.deepEqual(calls.slice(2), ["close", "destroy"]);
});

test("drain を渡すと、shutdown は close、drain、destroy の順に呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup(undefined, {
    drain: async () => {},
  });
  const started = lifecycle.start();
  loginDeferred.resolve();
  await started;

  await lifecycle.shutdown();
  assert.deepEqual(calls, ["login", "subscribe", "close", "drain", "destroy"]);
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
  assert.deepEqual(calls, ["login", "subscribe", "close", "drain"]);

  draining.resolve();
  await stopped;
  assert.deepEqual(calls, ["login", "subscribe", "close", "drain", "destroy"]);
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

  await assert.rejects(lifecycle.shutdown(), /boom/);
  assert.deepEqual(calls, ["login", "subscribe", "close", "drain", "destroy"]);
});

test("購読が無い終了 (login の前) でも、drain の後に destroy が呼ばれる", async () => {
  const { calls, lifecycle } = setup(undefined, { drain: async () => {} });
  await lifecycle.shutdown();
  assert.deepEqual(calls, ["drain", "destroy"]);
});

test("login の最中の shutdown は login の決着まで destroy を呼ばず、subscribe もしない", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  assert.deepEqual(calls, ["login"]);

  loginDeferred.resolve();
  await started;
  await stopped;
  assert.deepEqual(calls, ["login", "destroy"]);
});

test("login の最中の shutdown で login が reject しても、start だけが reject し destroy は呼ばれる", async (t) => {
  const unhandled = t.mock.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const { calls, logs, loginDeferred, lifecycle } = setup();
    const started = lifecycle.start();
    const startedResult = assert.rejects(started, /boom/);
    const stopped = lifecycle.shutdown();
    await flush();
    assert.deepEqual(calls, ["login"]);

    loginDeferred.reject(new Error("boom"));
    await startedResult;
    await stopped;
    await flush();
    assert.deepEqual(calls, ["login", "destroy"]);
    assert.equal(
      logs().some((log) => log.severityText === "WARN"),
      false,
    );
    await nextMacrotask();
    assert.equal(unhandled.mock.callCount(), 0);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("login が同期に throw したら start は reject し、shutdown は待たずに destroy を呼ぶ", async () => {
  const calls: string[] = [];
  const { logger } = collectingLogger();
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

  await assert.rejects(lifecycle.start(), /sync/);
  await lifecycle.shutdown();
  assert.deepEqual(calls, ["destroy"]);
});

test("login が失敗したら start は reject し、subscribe は呼ばれず、shutdown は destroy を呼ぶ", async () => {
  const { calls, loginDeferred, lifecycle } = setup();
  const started = lifecycle.start();
  loginDeferred.reject(new Error("boom"));
  await assert.rejects(started, /boom/);
  assert.deepEqual(calls, ["login"]);

  await lifecycle.shutdown();
  assert.deepEqual(calls, ["login", "destroy"]);
});

test("shutdown を 2 回呼んでも destroy は 1 回だけ呼ばれる", async () => {
  const { calls, lifecycle } = setup();
  const first = lifecycle.shutdown();
  const second = lifecycle.shutdown();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ["destroy"]);
});

test("start の前の shutdown は destroy だけを呼び、その後の start は login を呼ばない", async () => {
  const { calls, lifecycle } = setup();
  await lifecycle.shutdown();
  assert.deepEqual(calls, ["destroy"]);

  await lifecycle.start();
  assert.deepEqual(calls, ["destroy"]);
});

test("login が上限まで決着しなければ、上限を過ぎてから destroy を呼び、shutdown が解決する", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, logs, lifecycle } = setup(1000);
  void lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  t.mock.timers.tick(999);
  await flush();
  assert.deepEqual(calls, ["login"]);

  t.mock.timers.tick(1);
  await stopped;
  assert.deepEqual(calls, ["login", "destroy"]);
  const warns = logs().filter((log) => log.severityText === "WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0]?.body, "login が決着しないまま終了処理を進める。");
});

test("上限を過ぎた後に login が resolve しても、subscribe は呼ばれない", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, loginDeferred, lifecycle } = setup(1000);
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  t.mock.timers.tick(1000);
  await stopped;

  loginDeferred.resolve();
  await started;
  assert.deepEqual(calls, ["login", "destroy"]);
});

test("上限を過ぎた後に login が reject しても、unhandledRejection は起きない", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const unhandled = t.mock.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const { loginDeferred, lifecycle } = setup(1000);
    const started = lifecycle.start();
    const startedResult = assert.rejects(started, /boom/);
    const stopped = lifecycle.shutdown();
    await flush();
    t.mock.timers.tick(1000);
    await stopped;

    loginDeferred.reject(new Error("boom"));
    await startedResult;
    await nextMacrotask();
    assert.equal(unhandled.mock.callCount(), 0);
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});

test("login が上限より先に決着したら、タイマーは残らず警告も出ない", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, logs, loginDeferred, lifecycle } = setup(1000);
  const started = lifecycle.start();
  const stopped = lifecycle.shutdown();
  await flush();
  loginDeferred.resolve();
  await started;
  await stopped;
  assert.deepEqual(calls, ["login", "destroy"]);

  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(calls, ["login", "destroy"]);
  assert.equal(
    logs().some((log) => log.severityText === "WARN"),
    false,
  );
});

test("close と destroy が両方失敗したら、close の例外で reject し、destroy の例外を error ログに残す", async () => {
  const closeError = new Error("close failed");
  const destroyError = new Error("destroy failed");
  const { logger, logs } = collectingLogger();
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
  await assert.rejects(lifecycle.shutdown(), (error) => {
    assert.equal(error, closeError);
    return true;
  });
  const errors = logs().filter((log) => log.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.body, "終了処理の後続の手順が失敗した。");
  assert.match(JSON.stringify(errors[0]), /destroy failed/);
});
