import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { reload } from "./reload.ts";
import { createLogger } from "../../logger.ts";
import type { ReloadOutcome } from "../../reload.ts";
import type { Settings } from "../../settings/load.ts";

const settings = {
  conversations: {
    channels: new Map([["1", {}]]),
    threads: new Map(),
  },
  warnings: ["警告 1"],
} as unknown as Settings;

async function run(outcome: ReloadOutcome): Promise<string> {
  const editReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: "c",
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "reload",
    },
    deferReply: async () => {},
    editReply,
  };
  const handle = slashCommand("todaimori", "説明。", reload).handler({
    logger: createLogger({ level: "ERROR", write: () => {} }),
    idPrefix: "d",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
    reload: async () => outcome,
    conversationStatus: () => {
      throw new Error("未使用である。");
    },
    listSchedulers: async () => ({ status: 200, items: [] }),
    triggerScheduler: async () => 204,
  });
  await handle(interaction);
  return (editReply.mock.calls[0].arguments[0] as { content: string }).content;
}

test("done は件数・注意・警告・エラーを並べる", async () => {
  const content = await run({
    kind: "done",
    settings,
    notices: ["再起動が要る"],
    sync: { registered: 2, removed: 1, errors: ["/a.md: 受け付けなかった"] },
  });

  assert.ok(content.startsWith("設定を読み直した。"));
  assert.ok(content.includes("channel 1 件、thread 0 件"));
  assert.ok(content.includes("登録 2 件、削除 1 件"));
  assert.ok(content.includes("再起動が要る"));
  assert.ok(content.includes("警告 1"));
  assert.ok(content.includes("/a.md: 受け付けなかった"));
});

test("load-failed は読み直す前の設定のまま動く旨とエラーを返す", async () => {
  const content = await run({ kind: "load-failed", message: "不備がある" });

  assert.equal(
    content,
    "設定の読み込みに失敗した。読み直す前の設定のまま動く。\n不備がある",
  );
});

test("sync-failed は揃えられなかった旨と注意・エラーを返す", async () => {
  const content = await run({
    kind: "sync-failed",
    settings,
    notices: ["再起動が要る"],
    message: "接続できない",
  });

  assert.equal(
    content,
    "設定は読み直したが、定期実行を server と揃えられなかった。\n再起動が要る\n接続できない",
  );
});

test("busy は読み直しの最中である旨を返す", async () => {
  assert.equal(await run({ kind: "busy" }), "読み直しの最中である。");
});
