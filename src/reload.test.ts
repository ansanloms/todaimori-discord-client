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
    current?: () => Settings;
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
    current: () => {
      calls.push("current");
      return overrides.current ? overrides.current() : settings;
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

test("実行中の 2 回目の reload は、終わった後に 1 回だけ走る", async () => {
  const gate = deferred<SyncResult>();
  let n = 0;
  const { calls, reloader } = setup({
    sync: () => (n++ === 0 ? gate.promise : Promise.resolve(syncResult)),
  });

  const first = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  const second = reloader.reload();
  assert.equal(calls.filter((c) => c === "load").length, 1);

  gate.resolve(syncResult);
  assert.equal((await first).kind, "done");
  assert.equal((await second).kind, "done");
  assert.equal(calls.filter((c) => c === "load").length, 2);
});

test("実行中の複数の reload は 1 回の追い実行にまとまり、全員が同じ結果を受け取る", async () => {
  const gate = deferred<SyncResult>();
  let n = 0;
  const { calls, reloader } = setup({
    sync: () => (n++ === 0 ? gate.promise : Promise.resolve(syncResult)),
  });

  const first = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  const a = reloader.reload();
  const b = reloader.reload();
  const c = reloader.reload();

  gate.resolve(syncResult);
  await first;
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.equal(ra, rb);
  assert.equal(rb, rc);
  assert.equal(calls.filter((x) => x === "load").length, 2);
});

test("reload 中の sync は、終わった後に current() の最新値で走る", async () => {
  const gate = deferred<SyncResult>();
  const latest = { warnings: ["新しい"] } as unknown as Settings;
  let current = settings;
  const synced: Settings[] = [];
  const reloader = createReloader({
    load: async () => settings,
    apply: () => {
      current = latest;
      return [];
    },
    current: () => current,
    sync: (target) => {
      synced.push(target);
      return synced.length === 1 ? gate.promise : Promise.resolve(syncResult);
    },
  });

  const running = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  const queued = reloader.sync();
  assert.equal(synced.length, 1);

  gate.resolve(syncResult);
  await running;
  assert.deepEqual(await queued, syncResult);
  assert.equal(synced.length, 2);
  assert.equal(synced[1], latest);
});

test("実行中の reload と sync が 1 つずつ溜まったら、reload、sync の順に走る", async () => {
  const gate = deferred<SyncResult>();
  let n = 0;
  const { calls, reloader } = setup({
    sync: () => (n++ === 0 ? gate.promise : Promise.resolve(syncResult)),
  });

  const first = reloader.reload();
  await new Promise((resolve) => setImmediate(resolve));
  const s = reloader.sync();
  const r = reloader.reload();

  gate.resolve(syncResult);
  await Promise.all([first, s, r]);
  assert.deepEqual(calls, [
    "load",
    "apply",
    "sync",
    "load",
    "apply",
    "sync",
    "current",
    "sync",
  ]);
});

test("sync が reject したら呼び出し元に伝わり、キューは止まらない", async () => {
  let fail = true;
  const { reloader } = setup({
    sync: async () => {
      if (fail) {
        throw new Error("x");
      }
      return syncResult;
    },
  });

  await assert.rejects(reloader.sync(), /x/);
  fail = false;
  assert.equal((await reloader.reload()).kind, "done");
  assert.deepEqual(await reloader.sync(), syncResult);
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
