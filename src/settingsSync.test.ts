import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SchedulerApi } from "./server/schedulers.ts";
import { loadSettings } from "./settings/load.ts";
import { createSettingsStore, createSettingsSync } from "./settingsSync.ts";
import { recordingLogger } from "./testing/logger.ts";

let dir: string;

// general.md は必須なので、各テストの前に mention で置く。
const writeGeneral = (trigger: "mention" | "all") =>
  Bun.write(
    join(dir, "conversations", "general.md"),
    `---\nmodel: m\neffort: medium\ntrigger: ${trigger}\n---\n`,
  );

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "settings-sync-"));
  await writeGeneral("mention");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const schedulerApi: SchedulerApi = {
  put: async () => ({ status: 200 }),
  list: async () => ({ status: 200, items: [] }),
  remove: async () => ({ status: 204 }),
  trigger: async () => ({ status: 202 }),
};

test("読み直しで設定を差し替えて VC を揃え、本文の受け取りが要るなら知らせる", async () => {
  const store = createSettingsStore(await loadSettings(dir, "p"));
  const logger = recordingLogger();
  const { linesOf } = logger;
  let synced = 0;
  const { runReload } = createSettingsSync({
    config: { configDir: dir, idPrefix: "p" },
    logger,
    schedulerApi,
    store,
    syncVoice: () => {
      synced += 1;
    },
  });
  await writeGeneral("all");

  await runReload();

  expect(store.current().conversations.general.trigger).toBe("all");
  expect(store.needsRestart(store.current().conversations)).toBe(true);
  expect(synced).toBe(1);
  expect(linesOf("warn")).toHaveLength(1);
  const status = await Bun.file(join(dir, ".reload-status.json")).json();
  expect(status.kind).toBe("done");
  expect(status.notices).toHaveLength(1);
});

test("起動時から trigger: all なら再起動は要らない", async () => {
  await writeGeneral("all");
  const store = createSettingsStore(await loadSettings(dir, "p"));
  expect(store.messageContent).toBe(true);
  expect(store.needsRestart(store.current().conversations)).toBe(false);
});
