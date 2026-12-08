import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import type { ConversationStatus } from "../../status.ts";
import { slashCommand } from "../slash.ts";
import { status } from "./status.ts";
import { collectingLogger } from "../../testing/logs.ts";

function fakeInteraction(channelId = "channel-1", channel: unknown = null) {
  const editReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId,
    user: { id: "user-1" },
    channel,
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "status",
    },
    deferReply: async () => {},
    editReply,
  };
  return { interaction, editReply };
}

function base(values: Partial<ConversationStatus> = {}): ConversationStatus {
  return {
    conversationId: "prefix:channel-1",
    state: "idle",
    approvalCount: 0,
    questionCount: 0,
    model: "m",
    effort: "e",
    trigger: "mention",
    files: ["conversations/general.md"],
    restartRequired: false,
    ...values,
  };
}

function setup(conversationStatus: (place: any) => ConversationStatus) {
  const { logger, logs } = collectingLogger("DEBUG");
  const handle = slashCommand("todaimori", "説明。", status).handler({
    logger,
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
    conversationStatus,
    listSchedulers: async () => ({ status: 200, items: [] }),
    triggerScheduler: async () => 204,
    runTask: async () => ({ kind: "ok" }),
    listTasks: () => [],
    listLocalSchedulers: () => [],
    joinVoice: async () => "joined",
    leaveVoice: async () => "left",
    restart: () => {},
  });
  return { handle, logs };
}

async function content(value: ConversationStatus) {
  const { handle } = setup(() => value);
  const { interaction, editReply } = fakeInteraction();
  await handle(interaction);
  return (editReply.mock.calls[0].arguments[0] as { content: string }).content;
}

test("conversationStatus に c.place が渡る", async () => {
  const conversationStatus = mock.fn((_place: unknown) => base());
  const { handle } = setup(conversationStatus);
  const { interaction } = fakeInteraction("thread-1", {
    isThread: () => true,
    parentId: "parent-1",
    type: 11,
  });

  await handle(interaction);

  assert.equal(conversationStatus.mock.callCount(), 1);
  assert.deepEqual(conversationStatus.mock.calls[0].arguments[0], {
    kind: "thread",
    threadId: "thread-1",
    parentId: "parent-1",
  });
});

test("応答文: idle", async () => {
  assert.equal(
    await content(base()),
    [
      "会話: `prefix:channel-1`",
      "状態: 待機中 (idle)",
      "承認待ち: 0 件、質問待ち: 0 件",
      "model: `m`",
      "effort: `e`",
      "trigger: `mention`",
      "設定のファイル:",
      "- `conversations/general.md`",
    ].join("\n"),
  );
});

test("応答文: running", async () => {
  assert.equal(
    await content(base({ state: "running", trigger: "all" })),
    [
      "会話: `prefix:channel-1`",
      "状態: 実行中 (running)",
      "承認待ち: 0 件、質問待ち: 0 件",
      "model: `m`",
      "effort: `e`",
      "trigger: `all`",
      "設定のファイル:",
      "- `conversations/general.md`",
    ].join("\n"),
  );
});

test("応答文: waiting", async () => {
  assert.equal(
    await content(
      base({ state: "waiting", approvalCount: 2, questionCount: 1 }),
    ),
    [
      "会話: `prefix:channel-1`",
      "状態: 答え待ち (waiting)",
      "承認待ち: 2 件、質問待ち: 1 件",
      "model: `m`",
      "effort: `e`",
      "trigger: `mention`",
      "設定のファイル:",
      "- `conversations/general.md`",
    ].join("\n"),
  );
});

test("応答文: ファイルが 2 件", async () => {
  assert.equal(
    await content(
      base({
        files: ["conversations/general.md", "conversations/channel-1.md"],
      }),
    ),
    [
      "会話: `prefix:channel-1`",
      "状態: 待機中 (idle)",
      "承認待ち: 0 件、質問待ち: 0 件",
      "model: `m`",
      "effort: `e`",
      "trigger: `mention`",
      "設定のファイル:",
      "- `conversations/general.md`",
      "- `conversations/channel-1.md`",
    ].join("\n"),
  );
});

test("応答文: restartRequired が真のときだけ注意の行が付く", async () => {
  const notice =
    "注意: `trigger: all` の設定があるが、発言の本文を受け取る設定は起動時に決まる。反映には再起動が要る。";

  const on = await content(base({ restartRequired: true }));
  const off = await content(base({ restartRequired: false }));

  assert.equal(on.split("\n").at(-1), notice);
  assert.ok(!off.includes("注意"));
});

test("ログを 1 行も出さない", async () => {
  const { handle, logs } = setup(() => base());
  const { interaction } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(logs(), []);
});

test("permissionMode があれば effort の次の行に出す", async () => {
  const text = await content(base({ permissionMode: "acceptEdits" }));
  const lines = text.split("\n");

  assert.equal(
    lines[lines.indexOf("effort: `e`") + 1],
    "permissionMode: `acceptEdits`",
  );
});

test("permissionMode が無ければ行を出さない", async () => {
  assert.doesNotMatch(await content(base()), /permissionMode/);
});
