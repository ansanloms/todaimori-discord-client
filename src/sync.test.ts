import assert from "node:assert/strict";
import { test } from "node:test";
import { syncSettings } from "./sync.ts";

const schedulerOk = async () => ({ registered: 2, removed: 1, errors: [] });
const externalOk = async () => ({ put: 1, errors: [] });

function counted<T>(fn: () => Promise<T>) {
  const calls = { n: 0 };
  return {
    calls,
    fn: () => {
      calls.n += 1;
      return fn();
    },
  };
}

test("両方成功: errors は空で external を送る", async () => {
  const external = counted(externalOk);
  const result = await syncSettings({
    syncSchedulers: schedulerOk,
    syncExternal: external.fn,
    sendExternal: true,
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.registered, 2);
  assert.equal(external.calls.n, 1);
});

test("external の PUT が失敗: errors に載り、定期実行の失敗は 0 と数える", async () => {
  const result = await syncSettings({
    syncSchedulers: schedulerOk,
    syncExternal: async () => ({
      put: 0,
      errors: ["会話 a の設定を送れなかった"],
    }),
    sendExternal: true,
  });
  assert.deepEqual(result.errors, ["会話 a の設定を送れなかった"]);
  assert.equal(result.externalErrorCount, 1);
  assert.equal(result.errors.length - (result.externalErrorCount ?? 0), 0);
});

test("定期実行が投げ external も失敗: message に両方、cause は元の例外", async () => {
  const original = new Error("server が落ちてる");
  await assert.rejects(
    syncSettings({
      syncSchedulers: async () => {
        throw original;
      },
      syncExternal: async () => ({
        put: 0,
        errors: ["会話 a の設定を送れなかった"],
      }),
      sendExternal: true,
    }),
    (error: Error) => {
      assert.match(error.message, /server が落ちてる/);
      assert.match(error.message, /会話 a の設定を送れなかった/);
      assert.equal(error.cause, original);
      return true;
    },
  );
});

test("定期実行が投げ external は成功: 元の例外をそのまま投げる", async () => {
  const original = new Error("server が落ちてる");
  const external = counted(externalOk);
  await assert.rejects(
    syncSettings({
      syncSchedulers: async () => {
        throw original;
      },
      syncExternal: external.fn,
      sendExternal: true,
    }),
    (error) => error === original,
  );
  assert.equal(external.calls.n, 1);
});

test("external の呼び出し自体が投げる: 定期実行の結果は保たれ errors に 1 件載る", async () => {
  const result = await syncSettings({
    syncSchedulers: schedulerOk,
    syncExternal: async () => {
      throw new Error("変数を取れない");
    },
    sendExternal: true,
  });
  assert.equal(result.registered, 2);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /変数を取れない/);
  assert.equal(result.externalErrorCount, 1);
});

test("ready 前: external を呼ばない", async () => {
  const external = counted(externalOk);
  const result = await syncSettings({
    syncSchedulers: schedulerOk,
    syncExternal: external.fn,
    sendExternal: false,
  });
  assert.equal(external.calls.n, 0);
  assert.deepEqual(result.errors, []);
});
