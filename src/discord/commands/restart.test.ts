import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { restart } from "./restart.ts";
import { collectingLogger } from "../../testing/logs.ts";

test("再起動する旨を返し、応答を送り終えた後に restart を 1 回だけ呼ぶ", async () => {
  const order: string[] = [];
  const editReply = mock.fn(async (_options: unknown) => {
    order.push("editReply");
  });
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: "channel-1",
    user: { id: "user-1" },
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "restart",
    },
    deferReply: async () => {},
    editReply,
  };
  const { logger } = collectingLogger();
  const restartEnv = mock.fn(() => {
    order.push("restart");
  });
  const handle = slashCommand(
    "todaimori",
    "todaimori を操作する。",
    restart,
  ).handler({
    logger,
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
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
    restart: restartEnv,
  });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "再起動する。",
  });
  assert.equal(restartEnv.mock.callCount(), 1);
  assert.deepEqual(order, ["editReply", "restart"]);
});
