import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import type { ResetOutcome } from "../../bridge/input.ts";
import { slashCommand } from "../slash.ts";
import { reset } from "./reset.ts";
import { collectingLogger } from "../../testing/logs.ts";

function fakeInteraction(channelId = "channel-1", channel: unknown = null) {
  const deferReply = mock.fn(async (_options: unknown) => {});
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
      getSubcommand: () => "reset",
    },
    deferReply,
    editReply,
  };
  return { interaction, editReply };
}

function setup(resetConversation: (place: any) => Promise<ResetOutcome>) {
  const logger = collectingLogger("DEBUG").logger;
  const handle = slashCommand(
    "todaimori",
    "todaimori を操作する。",
    reset,
  ).handler({
    logger,
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation,
    conversationStatus: () => {
      throw new Error("未使用である。");
    },
    listSchedulers: async () => ({ status: 200, items: [] }),
    triggerScheduler: async () => 204,
    runTask: async () => ({ kind: "ok" }),
    listTasks: () => [],
    listLocalSchedulers: () => [],
    joinVoice: async () => "joined",
    leaveVoice: async () => "left",
    restart: () => {},
  });
  return { handle };
}

test("resetConversation に c.place が渡る", async () => {
  const resetConversation = mock.fn(
    async (_place: unknown): Promise<ResetOutcome> => ({
      kind: "done",
      existed: true,
    }),
  );
  const { handle } = setup(resetConversation);
  const { interaction } = fakeInteraction("thread-1", {
    isThread: () => true,
    parentId: "parent-1",
    type: 11,
  });

  await handle(interaction);

  assert.equal(resetConversation.mock.callCount(), 1);
  assert.deepEqual(resetConversation.mock.calls[0].arguments[0], {
    kind: "thread",
    threadId: "thread-1",
    parentId: "parent-1",
  });
});

const cases: [string, ResetOutcome, string][] = [
  [
    "done、existed が true",
    { kind: "done", existed: true },
    "会話を消して作り直した。文脈は空である。",
  ],
  [
    "done、existed が false",
    { kind: "done", existed: false },
    "この場所の会話はまだ無かった。新しく作った。",
  ],
  [
    "delete-failed、status あり",
    { kind: "delete-failed", status: 500 },
    "会話の削除に失敗した (status 500)。",
  ],
  [
    "delete-failed、status 無し",
    { kind: "delete-failed" },
    "会話の削除に失敗した (server の応答が無かった)。",
  ],
  [
    "recreate-failed、existed が true",
    { kind: "recreate-failed", existed: true, status: 500 },
    "文脈は消えたが、会話を作り直せなかった (status 500)。会話は次の発言で作られる。",
  ],
  [
    "recreate-failed、existed が false",
    { kind: "recreate-failed", existed: false, status: 400 },
    "会話を作れなかった (status 400)。会話は次の発言で作られる。",
  ],
  [
    "recreate-failed、status 無し",
    { kind: "recreate-failed", existed: true },
    "文脈は消えたが、会話を作り直せなかった (server の応答が無かった)。会話は次の発言で作られる。",
  ],
];

for (const [name, outcome, content] of cases) {
  test(`応答文: ${name}`, async () => {
    const { handle } = setup(async () => outcome);
    const { interaction, editReply } = fakeInteraction();

    await handle(interaction);

    assert.deepEqual(editReply.mock.calls[0].arguments[0], { content });
  });
}
