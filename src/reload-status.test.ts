import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { Logger } from "./logging/logging.ts";
import type { ReloadOutcome } from "./reload.ts";
import { writeReloadStatus } from "./reload-status.ts";
import type { Settings } from "./settings/load.ts";

const logger: Logger = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
};
const now = Temporal.Instant.from("2026-12-04T01:02:03Z");
const settings = { warnings: ["警告"] } as unknown as Settings;

async function write(outcome: ReloadOutcome) {
  const dir = await mkdtemp(join(tmpdir(), "status-"));
  try {
    await writeReloadStatus(dir, outcome, now, logger);
    const files = await readdir(dir);
    const body = JSON.parse(
      await readFile(join(dir, ".reload-status.json"), "utf8"),
    );
    return { files, body };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("load-failed は message を載せ、warnings・notices・errors は空にする", async () => {
  const { files, body } = await write({ kind: "load-failed", message: "不備" });
  expect(files).toStrictEqual([".reload-status.json"]);
  expect(body).toStrictEqual({
    kind: "load-failed",
    message: "不備",
    warnings: [],
    notices: [],
    errors: [],
    at: "2026-12-04T01:02:03Z",
  });
});

test("sync-failed は message・warnings・notices を載せる", async () => {
  const { files, body } = await write({
    kind: "sync-failed",
    settings,
    notices: ["注意"],
    message: "接続できない",
  });
  expect(files).toStrictEqual([".reload-status.json"]);
  expect(body).toStrictEqual({
    kind: "sync-failed",
    message: "接続できない",
    warnings: ["警告"],
    notices: ["注意"],
    errors: [],
    at: "2026-12-04T01:02:03Z",
  });
});

test("done は message が null で、sync.errors を errors に載せる", async () => {
  const { files, body } = await write({
    kind: "done",
    settings,
    notices: [],
    sync: { registered: 1, removed: 0, errors: ["a"] },
  });
  expect(files).toStrictEqual([".reload-status.json"]);
  expect(body).toStrictEqual({
    kind: "done",
    message: null,
    warnings: ["警告"],
    notices: [],
    errors: ["a"],
    at: "2026-12-04T01:02:03Z",
  });
});

test("書き込みに失敗しても reject せず warn を出す", async () => {
  const warned: string[] = [];
  await writeReloadStatus(
    "/nonexistent-dir-for-test",
    { kind: "load-failed", message: "x" },
    now,
    { ...logger, warn: (body) => warned.push(body) },
  );
  expect(warned.length).toBe(1);
});

test("同時に書いても両方成功し、warn も一時ファイルも残らない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "status-"));
  const warns: string[] = [];
  const spy: Logger = {
    ...logger,
    warn: (message) => void warns.push(message),
  };
  try {
    const outcome: ReloadOutcome = { kind: "load-failed", message: "不備" };
    await Promise.all([
      writeReloadStatus(dir, outcome, now, spy),
      writeReloadStatus(dir, outcome, now, spy),
    ]);
    expect(warns).toStrictEqual([]);
    expect(await readdir(dir)).toStrictEqual([".reload-status.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rename に失敗したら warn を出し、一時ファイルを残さない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "status-"));
  const warns: string[] = [];
  try {
    // 書き込み先が中身のあるディレクトリだと rename が失敗する。
    await mkdir(join(dir, ".reload-status.json"));
    await writeFile(join(dir, ".reload-status.json", "keep"), "");
    await writeReloadStatus(dir, { kind: "load-failed", message: "x" }, now, {
      ...logger,
      warn: (message) => void warns.push(message),
    });
    expect(warns.length).toBe(1);
    expect(await readdir(dir)).toStrictEqual([".reload-status.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
