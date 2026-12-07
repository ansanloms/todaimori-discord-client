import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { voice } from "./voice.ts";
import type { JoinResult, LeaveResult } from "../voice.ts";
import { collectingLogger } from "../../testing/logs.ts";

function fakeInteraction(subcommand: string) {
  const editReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: "channel-1",
    user: { id: "user-1" },
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => subcommand,
    },
    deferReply: async () => {},
    editReply,
  };
  return { interaction, editReply };
}

function setup(env: {
  joinVoice?: (userId: string) => Promise<JoinResult>;
  leaveVoice?: () => Promise<LeaveResult>;
}) {
  const { logger } = collectingLogger();
  return slashCommand("todaimori", "説明。", voice).handler({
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
    joinVoice: env.joinVoice ?? (async () => "joined"),
    leaveVoice: env.leaveVoice ?? (async () => "left"),
    restart: () => {},
  });
}

const joinCases: [JoinResult, string][] = [
  ["joined", "VC に入った。"],
  ["not_in_voice", "実行者が VC にいない。"],
  ["failed", "VC に入れなかった。"],
];

for (const [result, content] of joinCases) {
  test(`voice join は ${result} のとき「${content}」と返す`, async () => {
    const joinVoice = mock.fn(async (_userId: string) => result);
    const handle = setup({ joinVoice });
    const { interaction, editReply } = fakeInteraction("join");
    await handle(interaction);
    assert.deepEqual(joinVoice.mock.calls[0].arguments, ["user-1"]);
    assert.deepEqual(editReply.mock.calls[0].arguments, [{ content }]);
  });
}

const leaveCases: [LeaveResult, string][] = [
  ["left", "VC から出た。"],
  ["not_joined", "VC に入っていない。"],
];

for (const [result, content] of leaveCases) {
  test(`voice leave は ${result} のとき「${content}」と返す`, async () => {
    const handle = setup({ leaveVoice: async () => result });
    const { interaction, editReply } = fakeInteraction("leave");
    await handle(interaction);
    assert.deepEqual(editReply.mock.calls[0].arguments, [{ content }]);
  });
}
