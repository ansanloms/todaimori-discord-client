import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType, MessageFlags } from "discord.js";
import { commandDefinition, createCommandHandler } from "./commands.ts";
import { createLogger } from "../logger.ts";

function setupLogger() {
  const lines: string[] = [];
  const logger = createLogger({
    level: "debug",
    write: (line) => {
      lines.push(line);
    },
  });
  const byLevel = (level: string) =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.level === level);
  return { logger, byLevel };
}

type FakeOptions = {
  chatInput?: boolean;
  commandName?: string;
  subcommand?: string;
  group?: string | null;
  channelId?: string;
};

function fakeInteraction(options: FakeOptions = {}) {
  const deferReply = mock.fn(async (_options: unknown) => {});
  const editReply = mock.fn(async (_options: unknown) => {});
  const chatInput = options.chatInput ?? true;
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: options.channelId ?? "channel-1",
    commandName: options.commandName ?? "todaimori",
    isChatInputCommand: () => chatInput,
    options: {
      getSubcommandGroup: () => options.group ?? null,
      getSubcommand: () => options.subcommand ?? "stop",
    },
    deferReply,
    editReply,
  };
  return { interaction, deferReply, editReply };
}

function setup(stopConversation: (id: string) => Promise<number>) {
  const { logger, byLevel } = setupLogger();
  const handle = createCommandHandler({
    logger,
    idPrefix: "prefix",
    stopConversation,
  });
  return { handle, byLevel };
}

test("slash command 以外は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => 204);
  const { interaction, deferReply, editReply } = fakeInteraction({
    chatInput: false,
  });

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
  assert.equal(editReply.mock.callCount(), 0);
  assert.equal(byLevel("warn").length, 1);
});

test("別名の command は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => 204);
  const { interaction, deferReply, editReply } = fakeInteraction({
    commandName: "other",
  });

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
  assert.equal(editReply.mock.callCount(), 0);
  assert.equal(byLevel("warn").length, 1);
});

test("stop は ephemeral で defer し、会話 ID で stopConversation を呼ぶ", async () => {
  const stopConversation = mock.fn(async (_id: string) => 204);
  const { handle } = setup(stopConversation);
  const { interaction, deferReply } = fakeInteraction({
    channelId: "channel-9",
  });

  await handle(interaction);

  assert.deepEqual(deferReply.mock.calls[0].arguments[0], {
    flags: MessageFlags.Ephemeral,
  });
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
  assert.equal(byLevel("error").length, 0);
});

test("status 404 は会話が無い旨を返す", async () => {
  const { handle, byLevel } = setup(async () => 404);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "この場所の会話はまだ無い。",
  });
  assert.equal(byLevel("error").length, 0);
});

test("status 500 は失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => 500);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "停止に失敗した (status 500)。",
  });
  assert.equal(byLevel("error").length, 1);
});

test("stopConversation が reject しても、失敗の応答を返して外へ漏らさない", async () => {
  const { handle, byLevel } = setup(async () => {
    throw new Error("接続できない");
  });
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "処理に失敗した。",
  });
  assert.equal(byLevel("error").length, 1);
});

test("表に無いサブコマンドは未対応の旨を返す", async () => {
  const { handle } = setup(async () => 204);
  const { interaction, editReply } = fakeInteraction({ subcommand: "unknown" });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "未対応のサブコマンドである。",
  });
});

test("commandDefinition は todaimori で、サブコマンドは stop の 1 つだけである", () => {
  assert.equal(commandDefinition.name, "todaimori");
  assert.deepEqual(
    commandDefinition.options?.map((option) => option.name),
    ["stop"],
  );
});
