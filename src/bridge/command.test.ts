import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runCommand, stopCommands } from "./command.ts";

const base = { cwd: tmpdir(), timeoutMs: 10_000, maxStdout: 10_000 };

test("exit 0 の stdout を返す", async () => {
  const result = await runCommand({ ...base, command: "printf 'あ\\nい'" });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "あ\nい");
    assert.equal(result.truncated, false);
  }
});

test("非 0 の終了コードと stderr の末尾を返す", async () => {
  const result = await runCommand({
    ...base,
    command: "echo oops >&2; exit 3",
  });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.code, 3);
    assert.equal(result.stdout, "");
    assert.equal(result.stderrTail, "oops\n");
  }
});

test("stderr は末尾だけを持つ", async () => {
  const result = await runCommand({
    ...base,
    command: "head -c 5000 /dev/zero | tr '\\0' a >&2; printf END >&2",
  });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.stderrTail.length, 4000);
    assert.ok(result.stderrTail.endsWith("aEND"));
  }
});

test("stdout は上限で打ち切って truncated にする", async () => {
  const result = await runCommand({
    ...base,
    maxStdout: 10,
    command: "head -c 100000 /dev/zero | tr '\\0' x",
  });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "x".repeat(10));
    assert.equal(result.truncated, true);
  }
});

test("上限ちょうどなら truncated にしない", async () => {
  const result = await runCommand({
    ...base,
    maxStdout: 3,
    command: "printf abc",
  });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.stdout, "abc");
    assert.equal(result.truncated, false);
  }
});

test("時間切れでは子孫まで止める", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "command-test-"));
  try {
    const marker = path.join(dir, "marker");
    // 空白を含む path でも壊れないよう、環境変数で渡す。
    process.env.COMMAND_TEST_MARKER = marker;
    // sh の子 (sleep の後に marker を書く sh) が、時間切れの後に生き残らないことを確かめる。
    const result = await runCommand({
      ...base,
      timeoutMs: 200,
      command: `(sleep 1; echo alive > "$COMMAND_TEST_MARKER") & wait`,
    });
    assert.equal(result.kind, "timeout");
    await sleep(1500);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally {
    delete process.env.COMMAND_TEST_MARKER;
    await rm(dir, { recursive: true, force: true });
  }
});

test("存在しない cwd では起動の失敗を返す", async () => {
  const result = await runCommand({
    ...base,
    cwd: "/nonexistent-dir-for-command-test",
    command: "true",
  });
  assert.equal(result.kind, "spawn-error");
});

test("stdout の打ち切りは surrogate pair を割らない", async () => {
  const result = await runCommand({
    ...base,
    maxStdout: 3,
    // 絵文字 (2 code unit) が 2 つ。3 文字目で切ると pair が割れる。
    command: "printf '\\360\\237\\230\\200\\360\\237\\230\\200'",
  });
  assert.equal(result.kind, "exit");
  if (result.kind === "exit") {
    assert.equal(result.stdout, "\u{1F600}");
    assert.equal(result.truncated, true);
  }
});

// これより後ろのテストは stopCommands の掛け金が立った状態で走る。command を起動するテストはこの上に置く。
test("stopCommands は実行中の command を子孫ごと止め、結果は stopped になる", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "command-test-"));
  try {
    const marker = path.join(dir, "marker");
    process.env.COMMAND_TEST_MARKER = marker;
    const running = runCommand({
      ...base,
      command: `(sleep 1; echo alive > "$COMMAND_TEST_MARKER") & wait`,
    });
    await sleep(200);
    stopCommands();
    assert.deepEqual(await running, { kind: "stopped" });
    await sleep(1500);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally {
    delete process.env.COMMAND_TEST_MARKER;
    await rm(dir, { recursive: true, force: true });
  }
});

test("stopCommands の後に runCommand を呼ぶと、起動せず stopped を返す", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "command-test-"));
  try {
    const marker = path.join(dir, "marker");
    process.env.COMMAND_TEST_MARKER = marker;
    const result = await runCommand({
      ...base,
      command: 'echo spawned > "$COMMAND_TEST_MARKER"',
    });
    assert.deepEqual(result, { kind: "stopped" });
    await sleep(200);
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally {
    delete process.env.COMMAND_TEST_MARKER;
    await rm(dir, { recursive: true, force: true });
  }
});
