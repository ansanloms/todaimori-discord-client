import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { stop } from "./stop.ts";
import { collectingLogger } from "../../testing/logs.ts";

function fakeInteraction(channelId = "channel-1") {
  const deferReply = mock.fn(async (_options: unknown) => {});
  const editReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId,
    user: { id: "user-1" },
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "stop",
    },
    deferReply,
    editReply,
  };
  return { interaction, editReply };
}

function setup(stopConversation: (id: string) => Promise<number>) {
  const { logger, byLevel } = collectingLogger();
  const handle = slashCommand(
    "todaimori",
    "todaimori を操作する。",
    stop,
  ).handler({
    logger,
    idPrefix: "prefix",
    stopConversation,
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
    restart: () => {},
  });
  return { handle, byLevel };
}

test("会話 ID で stopConversation を呼ぶ", async () => {
  const stopConversation = mock.fn(async (_id: string) => 204);
  const { handle } = setup(stopConversation);
  const { interaction } = fakeInteraction("channel-9");

  await handle(interaction);

  assert.equal(stopConversation.mock.callCount(), 1);
  assert.equal(stopConversation.mock.calls[0].arguments[0], "prefix:channel-9");
});

test("status 204 は止めた旨を返す", async () => {
  const { handle, byLevel } = setup(async () => 204);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "実行を止めた。",
  });
  assert.equal(byLevel("ERROR").length, 0);
});

test("status 404 は会話が無い旨を返す", async () => {
  const { handle, byLevel } = setup(async () => 404);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "この場所の会話はまだ無い。",
  });
  assert.equal(byLevel("ERROR").length, 0);
});

test("status 500 は失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => 500);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "停止に失敗した (status 500)。",
  });
  assert.equal(byLevel("ERROR").length, 1);
});

test("stopConversation が reject したら、失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => {
    throw new Error("timeout");
  });
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "処理に失敗した。",
  });
  assert.equal(byLevel("ERROR").length, 1);
});
