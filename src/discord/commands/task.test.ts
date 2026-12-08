import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { task } from "./task.ts";
import { collectingLogger } from "../../testing/logs.ts";
import type { DefinitionSummary } from "../../settings/load.ts";
import type { TaskRunResult } from "../../bridge/task.ts";
import type { Place } from "../../settings/resolve.ts";

function fakeInteraction(subcommand: string, name?: string) {
  const editReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: "channel-1",
    user: { id: "user-1" },
    channel: { isThread: () => false, type: 0 },
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => subcommand,
      getString: () => name,
    },
    deferReply: async () => {},
    editReply,
  };
  const content = () =>
    (editReply.mock.calls[0].arguments[0] as { content: string }).content;
  return { interaction, content };
}

function setup(env: {
  runTask?: (name: string, place: Place) => Promise<TaskRunResult>;
  listTasks?: () => DefinitionSummary[];
}) {
  const { logger } = collectingLogger();
  const handle = slashCommand("todaimori", "説明。", task).handler({
    logger,
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
    conversationStatus: () => {
      throw new Error("未使用である。");
    },
    listSchedulers: async () => ({ status: 200, items: [] }),
    triggerScheduler: async () => 204,
    runTask: env.runTask ?? (async () => ({ kind: "ok" })),
    listTasks: env.listTasks ?? (() => []),
    listLocalSchedulers: () => [],
    joinVoice: async () => "joined",
    leaveVoice: async () => "left",
    restart: () => {},
  });
  return { handle };
}

test("list は名前を 1 行ずつ出す", async () => {
  const { handle } = setup({
    listTasks: () => [{ name: "a" }, { name: "b", description: "説明" }],
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content(), ["task は 2 件ある。", "- `a`", "- `b`"].join("\n"));
});

test("list は 0 件なら無い旨を返す", async () => {
  const { handle } = setup({});
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content(), "この client の task は無い。");
});

test("run は打った場所と名前で runTask を呼び、始めた旨を返す", async () => {
  const runTask = mock.fn(
    async (_name: string, _place: Place): Promise<TaskRunResult> => ({
      kind: "ok",
    }),
  );
  const { handle } = setup({ runTask });
  const { interaction, content } = fakeInteraction("run", "review");

  await handle(interaction);

  assert.equal(runTask.mock.callCount(), 1);
  assert.equal(runTask.mock.calls[0].arguments[0], "review");
  assert.deepEqual(runTask.mock.calls[0].arguments[1], {
    kind: "channel",
    channelId: "channel-1",
    voice: false,
  });
  assert.equal(content(), "task `review` をこの場所で始めた。");
});

test("run は thread で打つと thread の場所を渡す", async () => {
  const runTask = mock.fn(
    async (_name: string, _place: Place): Promise<TaskRunResult> => ({
      kind: "ok",
    }),
  );
  const { handle } = setup({ runTask });
  const { interaction } = fakeInteraction("run", "review");
  interaction.channel = { isThread: () => true, parentId: "parent-1", type: 0 };

  await handle(interaction);

  assert.deepEqual(runTask.mock.calls[0].arguments[1], {
    kind: "thread",
    threadId: "channel-1",
    parentId: "parent-1",
  });
});

test("run は定義が無ければ無い旨を返す", async () => {
  const { handle } = setup({ runTask: async () => ({ kind: "unknown" }) });
  const { interaction, content } = fakeInteraction("run", "review");

  await handle(interaction);

  assert.equal(content(), "task `review` は無い。");
});

test("run は場所へ送れなければ原因の文を返す", async () => {
  const { handle } = setup({
    runTask: async () => ({ kind: "place", reason: "場所に投稿できない。" }),
  });
  const { interaction, content } = fakeInteraction("run", "review");

  await handle(interaction);

  assert.equal(content(), "この場所には流せない。場所に投稿できない。");
});

test("run は model と effort を決められなければ原因の文を返す", async () => {
  const { handle } = setup({
    runTask: async () => ({ kind: "config", reason: "決められない。" }),
  });
  const { interaction, content } = fakeInteraction("run", "review");

  await handle(interaction);

  assert.equal(content(), "task `review` を始められない。決められない。");
});

test("run は送信に失敗したら原因の文を返し、ID を含めない", async () => {
  const { handle } = setup({
    runTask: async () => ({
      kind: "send",
      reason: "server が 500 を返した。",
    }),
  });
  const { interaction, content } = fakeInteraction("run", "review");

  await handle(interaction);

  assert.equal(
    content(),
    "task `review` の送信に失敗した。server が 500 を返した。",
  );
});

for (const name of ["a/b", "a b", "-a", "   ", "a`b"]) {
  test(`run は不正な名前 ${JSON.stringify(name)} では呼ばずに不正な旨を返す`, async () => {
    const runTask = mock.fn(
      async (_name: string, _place: Place): Promise<TaskRunResult> => ({
        kind: "ok",
      }),
    );
    const { handle } = setup({ runTask });
    const { interaction, content } = fakeInteraction("run", name);

    await handle(interaction);

    assert.equal(runTask.mock.callCount(), 0);
    assert.equal(content(), "名前が不正である。");
  });
}

test("run の autocomplete は listTasks の名前を返し、説明があれば表示名に添える", async () => {
  const { handle } = setup({
    listTasks: () => [
      { name: "daily", description: "毎日の確認" },
      { name: "weekly" },
    ],
  });
  const respond = mock.fn(async (_choices: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommandAutocomplete,
    commandName: "todaimori",
    isChatInputCommand: () => false,
    isAutocomplete: () => true,
    responded: false,
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "run",
      getFocused: () => ({ name: "name", value: "" }),
    },
    respond,
  };

  await handle(interaction);

  assert.deepEqual(respond.mock.calls[0].arguments[0], [
    { name: "daily — 毎日の確認", value: "daily" },
    { name: "weekly", value: "weekly" },
  ]);
});
