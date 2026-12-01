import assert from "node:assert/strict";
import { test } from "node:test";
import { createReloader } from "./reload.ts";
import type { SyncResult } from "./server/schedulers.ts";
import type { Settings } from "./settings/load.ts";

const settings = { warnings: [] } as unknown as Settings;
const syncResult: SyncResult = { registered: 1, removed: 0, errors: [] };

function setup(
  overrides: {
    load?: () => Promise<Settings>;
    sync?: () => Promise<SyncResult>;
  } = {},
) {
  const calls: string[] = [];
  const reloader = createReloader({
    load: async () => {
      calls.push("load");
      return overrides.load ? overrides.load() : settings;
    },
    apply: () => {
      calls.push("apply");
      return ["注意"];
    },
    sync: async () => {
      calls.push("sync");
      return overrides.sync ? overrides.sync() : syncResult;
    },
  });
  return { calls, reloader };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("load が reject したら apply も sync も呼ばず、エラーの文を返す", async () => {
  const { calls, reloader } = setup({
    load: async () => {
      throw new Error("不備がある");
    },
  });

  const outcome = await reloader.reload();

  assert.deepEqual(outcome, { kind: "load-failed", message: "不備がある" });
  assert.deepEqual(calls, ["load"]);
});

test("成功したら apply、sync の順に呼び、結果と注意の文を返す", async () => {
  const { calls, reloader } = setup();

  const outcome = await reloader.reload();

  assert.deepEqual(calls, ["load", "apply", "sync"]);
  assert.deepEqual(outcome, {
    kind: "done",
    settings,
    notices: ["注意"],
    sync: syncResult,
  });
});

test("sync が reject しても apply は済んでおり、失敗の種別を返す", async () => {
  const { calls, reloader } = setup({
    sync: async () => {
      throw new Error("接続できない");
    },
  });

  const outcome = await reloader.reload();

  assert.deepEqual(calls, ["load", "apply", "sync"]);
  assert.deepEqual(outcome, {
    kind: "sync-failed",
    settings,
    notices: ["注意"],
    message: "接続できない",
  });
});

test("揃えている最中の 2 回目の reload は busy を返し、終われば次は実行される", async () => {
  const gate = deferred<SyncResult>();
  const { calls, reloader } = setup({ sync: () => gate.promise });

  const first = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  const second = await reloader.reload();
  assert.deepEqual(second, { kind: "busy" });
  assert.equal(calls.filter((c) => c === "load").length, 1);

  gate.resolve(syncResult);
  await first;
  const third = await reloader.reload();
  assert.equal(third.kind, "done");
});

test("失敗で終わった後も、次の reload は実行される", async () => {
  let fail = true;
  const { reloader } = setup({
    sync: async () => {
      if (fail) {
        throw new Error("x");
      }
      return syncResult;
    },
  });

  assert.equal((await reloader.reload()).kind, "sync-failed");
  fail = false;
  assert.equal((await reloader.reload()).kind, "done");
});

test("起動時の sync の最中の reload は busy を返す", async () => {
  const gate = deferred<SyncResult>();
  const { calls, reloader } = setup({ sync: () => gate.promise });

  const startup = reloader.sync(settings);
  const outcome = await reloader.reload();
  assert.deepEqual(outcome, { kind: "busy" });
  assert.deepEqual(calls, ["sync"]);

  gate.resolve(syncResult);
  assert.deepEqual(await startup, syncResult);
});

test("reload の最中の起動時 sync は何もせず undefined を返す", async () => {
  const gate = deferred<SyncResult>();
  const { calls, reloader } = setup({ sync: () => gate.promise });

  const running = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await reloader.sync(settings), undefined);
  assert.equal(calls.filter((c) => c === "sync").length, 1);

  gate.resolve(syncResult);
  await running;
});

test("起動時の sync が reject しても印は下りる", async () => {
  let fail = true;
  const { reloader } = setup({
    sync: async () => {
      if (fail) {
        throw new Error("x");
      }
      return syncResult;
    },
  });

  await assert.rejects(reloader.sync(settings), /x/);
  fail = false;
  assert.equal((await reloader.reload()).kind, "done");
});
