import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType } from "discord.js";
import { slashCommand } from "../slash.ts";
import { scheduler } from "./scheduler.ts";
import { collectingLogger } from "../../testing/logs.ts";
import type { DefinitionSummary } from "../../settings/load.ts";
import type { SchedulerItem } from "../../server/schedulers.ts";

function fakeInteraction(subcommand: string, name?: string) {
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
  listSchedulers?: () => Promise<{ status: number; items: SchedulerItem[] }>;
  triggerScheduler?: (id: string) => Promise<number>;
  listLocalSchedulers?: () => DefinitionSummary[];
}) {
  const { logger, byLevel } = collectingLogger();
  const handle = slashCommand("todaimori", "説明。", scheduler).handler({
    logger,
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
    conversationStatus: () => {
      throw new Error("未使用である。");
    },
    listSchedulers:
      env.listSchedulers ?? (async () => ({ status: 200, items: [] })),
    triggerScheduler: env.triggerScheduler ?? (async () => 204),
    runTask: async () => ({ kind: "ok" }),
    listTasks: () => [],
    listLocalSchedulers: env.listLocalSchedulers ?? (() => []),
    joinVoice: async () => "joined",
    leaveVoice: async () => "left",
    restart: () => {},
  });
  return { handle, byLevel };
}

const item = (id: string, schedule = "0 9 * * *", once = false) => ({
  id,
  schedule,
  once,
});

test("list は自分の接頭辞の定義だけを server の順に出す", async () => {
  const { handle } = setup({
    listSchedulers: async () => ({
      status: 200,
      items: [
        item("prefix:b", "*/5 * * * *"),
        item("other:x"),
        item("prefixx:y"),
        item("prefix:a_1", "0 9 * * *", true),
      ],
    }),
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(
    content(),
    [
      "定期実行は 2 件ある。",
      "- `b` `*/5 * * * *` (繰り返し)",
      "- `a_1` `0 9 * * *` (1 回限り)",
    ].join("\n"),
  );
});

test("list の応答に input の値は含まれない", async () => {
  const { handle } = setup({
    listSchedulers: async () => ({
      status: 200,
      items: [{ ...item("prefix:a"), input: "秘密の本文" } as SchedulerItem],
    }),
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.ok(!content().includes("秘密の本文"));
});

test("list は 0 件なら無い旨を返す", async () => {
  const { handle } = setup({});
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content(), "この client の定期実行は無い。");
});

test("list は他の接頭辞の定義だけがある場合も無い旨を返す", async () => {
  const { handle } = setup({
    listSchedulers: async () => ({ status: 200, items: [item("other:x")] }),
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content(), "この client の定期実行は無い。");
});

test("list は status 500 で失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup({
    listSchedulers: async () => ({ status: 500, items: [] }),
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content(), "定期実行の一覧を取得できなかった (status 500)。");
  assert.equal(byLevel("ERROR").length, 1);
});

test("list は件数が多いと 2000 文字に収め、末尾に省いた旨を付ける", async () => {
  const { handle } = setup({
    listSchedulers: async () => ({
      status: 200,
      items: Array.from({ length: 200 }, (_, i) => item(`prefix:sched-${i}`)),
    }),
  });
  const { interaction, content } = fakeInteraction("list");

  await handle(interaction);

  assert.equal(content().length, 2000);
  assert.ok(content().endsWith("(長いので以降を省いた。)"));
});

test("trigger は <接頭辞>:<名前> で triggerScheduler を呼ぶ", async () => {
  const triggerScheduler = mock.fn(async (_id: string) => 204);
  const { handle } = setup({ triggerScheduler });
  const { interaction } = fakeInteraction("trigger", "morning");

  await handle(interaction);

  assert.equal(triggerScheduler.mock.callCount(), 1);
  assert.equal(triggerScheduler.mock.calls[0].arguments[0], "prefix:morning");
});

test("trigger は status 204 で発火した旨を返す", async () => {
  const { handle, byLevel } = setup({ triggerScheduler: async () => 204 });
  const { interaction, content } = fakeInteraction("trigger", "morning");

  await handle(interaction);

  assert.equal(content(), "定期実行 `morning` を発火した。");
  assert.equal(byLevel("ERROR").length, 0);
});

test("trigger は status 404 で無い旨を返す", async () => {
  const { handle, byLevel } = setup({ triggerScheduler: async () => 404 });
  const { interaction, content } = fakeInteraction("trigger", "morning");

  await handle(interaction);

  assert.equal(content(), "定期実行 `morning` は無い。");
  assert.equal(byLevel("ERROR").length, 0);
});

test("trigger は status 400 で名前が不正な旨を返す", async () => {
  const { handle, byLevel } = setup({ triggerScheduler: async () => 400 });
  const { interaction, content } = fakeInteraction("trigger", "morning");

  await handle(interaction);

  assert.equal(content(), "名前が不正である (status 400)。");
  assert.equal(byLevel("ERROR").length, 0);
});

test("trigger は status 500 で失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup({ triggerScheduler: async () => 500 });
  const { interaction, content } = fakeInteraction("trigger", "morning");

  await handle(interaction);

  assert.equal(content(), "発火に失敗した (status 500)。");
  assert.equal(byLevel("ERROR").length, 1);
});

for (const name of [
  "a/b",
  "a/../../conversations/x/stop#",
  "a b",
  "-a",
  "   ",
  "a`b",
]) {
  test(`trigger は不正な名前 ${JSON.stringify(name)} では呼ばずに不正な旨を返す`, async () => {
    const triggerScheduler = mock.fn(async (_id: string) => 204);
    const { handle, byLevel } = setup({ triggerScheduler });
    const { interaction, content } = fakeInteraction("trigger", name);

    await handle(interaction);

    assert.equal(triggerScheduler.mock.callCount(), 0);
    assert.equal(content(), "名前が不正である。");
    assert.equal(byLevel("ERROR").length, 0);
  });
}

test("trigger は規則に合う名前 a_b:c-1 で <接頭辞>:<名前> を呼ぶ", async () => {
  const triggerScheduler = mock.fn(async (_id: string) => 204);
  const { handle } = setup({ triggerScheduler });
  const { interaction } = fakeInteraction("trigger", "a_b:c-1");

  await handle(interaction);

  assert.equal(triggerScheduler.mock.calls[0].arguments[0], "prefix:a_b:c-1");
});

test("trigger の autocomplete は listLocalSchedulers の名前を返し (説明があれば表示名に添える)、server へ問い合わせない", async () => {
  const listSchedulers = mock.fn(async () => ({
    status: 200,
    items: [] as SchedulerItem[],
  }));
  const { handle } = setup({
    listSchedulers,
    listLocalSchedulers: () => [
      { name: "morning", description: "朝の通知" },
      { name: "night" },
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
      getSubcommand: () => "trigger",
      getFocused: () => ({ name: "name", value: "" }),
    },
    respond,
  };

  await handle(interaction);

  assert.deepEqual(respond.mock.calls[0].arguments[0], [
    { name: "morning — 朝の通知", value: "morning" },
    { name: "night", value: "night" },
  ]);
  assert.equal(listSchedulers.mock.callCount(), 0);
});
