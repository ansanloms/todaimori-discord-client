import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType, MessageFlags } from "discord.js";
import { Commands, slashCommand } from "./slash.ts";
import type { Candidate } from "./slash.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { Logger } from "../logger.ts";

type Env = { logger: Logger; label: string };

type FakeOptions = {
  chatInput?: boolean;
  autocomplete?: boolean;
  commandName?: string;
  subcommand?: string;
  group?: string | null;
  channelId?: string;
  channel?: unknown;
  strings?: Record<string, string>;
};

function fakeInteraction(options: FakeOptions = {}) {
  const deferReply = mock.fn(async (_options: unknown) => {});
  const editReply = mock.fn(async (_options: unknown) => {});
  const chatInput = options.chatInput ?? true;
  const interaction: any = {
    type: InteractionType.ApplicationCommand,
    channelId: options.channelId ?? "channel-1",
    user: { id: "user-1" },
    channel: options.channel ?? null,
    commandName: options.commandName ?? "test",
    isChatInputCommand: () => chatInput,
    isAutocomplete: () => options.autocomplete ?? false,
    options: {
      getSubcommandGroup: () => options.group ?? null,
      getSubcommand: () => options.subcommand ?? "ping",
      getString: (name: string) => options.strings?.[name],
    },
    deferReply,
    editReply,
  };
  return { interaction, deferReply, editReply };
}

function setup(app: Commands<Env>) {
  const { logger, byLevel } = collectingLogger();
  const handle = slashCommand("test", "テスト用。", app).handler({
    logger,
    label: "env-1",
  });
  return { handle, byLevel };
}

const pong = new Commands<Env>().command(
  "ping",
  "疎通を確かめる。",
  async (c) => c.text("pong"),
);

test("definition に宣言したサブコマンドの名前と説明が出る", () => {
  const app = new Commands<Env>()
    .command("a", "説明 a", async (c) => c.text("a"))
    .route(
      new Commands<Env>().command("b", "説明 b", async (c) => c.text("b")),
    );

  const { options } = slashCommand("test", "テスト用。", app).definition;

  assert.deepEqual(
    options?.map((o) => [o.name, o.description]),
    [
      ["a", "説明 a"],
      ["b", "説明 b"],
    ],
  );
});

test("definition にグループの名前・説明・配下のサブコマンドが出る", () => {
  const app = new Commands<Env>().route(
    "grp",
    "グループ説明",
    new Commands<Env>().command("inner", "内側", async (c) => c.text("x")),
  );

  const { options } = slashCommand("test", "テスト用。", app).definition;

  assert.equal(options?.length, 1);
  const group = options?.[0] as {
    name: string;
    description: string;
    options: { name: string; description: string }[];
  };
  assert.equal(group.name, "grp");
  assert.equal(group.description, "グループ説明");
  assert.deepEqual(
    group.options.map((o) => [o.name, o.description]),
    [["inner", "内側"]],
  );
});

test("同じ階層に同じ名前を 2 度宣言すると throw する", () => {
  const dup = () =>
    new Commands<Env>().command("a", "x", async (c) => c.text("a"));
  assert.throws(() => dup().command("a", "y", async (c) => c.text("a")), /a/);
  assert.throws(() => dup().route(dup()), /a/);
  assert.throws(() => dup().route("a", "グループ", dup()), /a/);
});

test("グループに説明か定義のどちらかが欠けていれば throw する", () => {
  const sub = new Commands<Env>().command("b", "b", async (c) => c.text("b"));
  assert.throws(
    () => new Commands<Env>().route("a", "x", undefined as never),
    /説明と定義/,
  );
  assert.throws(
    () => new Commands<Env>().route("a", undefined as never, sub),
    /説明と定義/,
  );
});

test("グループの中にグループを掛けた宣言は slashCommand が throw する", () => {
  const inner = new Commands<Env>().route(
    "deep",
    "深い",
    new Commands<Env>().command("x", "x", async (c) => c.text("x")),
  );
  const app = new Commands<Env>().route("grp", "外側", inner);

  assert.throws(() => slashCommand("test", "テスト用。", app), /deep/);
});

test("slash command 以外は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction({
    chatInput: false,
  });

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
  assert.equal(editReply.mock.callCount(), 0);
  assert.equal(byLevel("WARN").length, 1);
});

test("別名の command は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction({
    commandName: "other",
  });

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
  assert.equal(editReply.mock.callCount(), 0);
  assert.equal(byLevel("WARN").length, 1);
});

test("一致したサブコマンドの処理が c.env を受けて呼ばれる", async () => {
  const seen: unknown[] = [];
  const app = new Commands<Env>().command("ping", "疎通", async (c) => {
    seen.push(c.env.label);
    return c.text("pong");
  });
  const { handle } = setup(app);
  const { interaction } = fakeInteraction({ channelId: "channel-9" });

  await handle(interaction);

  assert.deepEqual(seen, ["env-1"]);
});

test("グループの下のサブコマンドも呼ばれる", async () => {
  const app = new Commands<Env>().route(
    "grp",
    "グループ",
    new Commands<Env>().command("inner", "内側", async (c) => c.text("inner!")),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction({
    group: "grp",
    subcommand: "inner",
  });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "inner!",
  });
});

test("ephemeral で defer し、処理の応答を editReply で返す", async () => {
  const { handle } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(deferReply.mock.calls[0].arguments[0], {
    flags: MessageFlags.Ephemeral,
  });
  assert.deepEqual(editReply.mock.calls[0].arguments[0], { content: "pong" });
});

test("処理が reject しても、失敗の応答を返し、error を 1 行出して外へ漏らさない", async () => {
  const app = new Commands<Env>().command("ping", "疎通", async () => {
    throw new Error("接続できない");
  });
  const { handle, byLevel } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "処理に失敗した。",
  });
  assert.equal(byLevel("ERROR").length, 1);
});

test("宣言に無いサブコマンドは未対応の旨を返す", async () => {
  const { handle, byLevel } = setup(pong);
  const { interaction, editReply } = fakeInteraction({ subcommand: "unknown" });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "未対応のサブコマンドである。",
  });
  assert.equal(editReply.mock.callCount(), 1);
  assert.equal(byLevel("ERROR").length, 0);
});

test("2000 文字を超える応答は上限に収め、末尾に省いた旨を付ける", async () => {
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text("あ".repeat(2001)),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  const { content } = editReply.mock.calls[0].arguments[0] as {
    content: string;
  };
  assert.equal(content.length, 2000);
  assert.ok(content.endsWith("(長いので以降を省いた。)"));
});

test("切れ目がサロゲートペアの途中に当たる応答は 1 つ手前で切る", async () => {
  const notice = "\n(長いので以降を省いた。)";
  const cut = 2000 - notice.length;
  // 絵文字の上位サロゲートがちょうど切れ目の直前に来る。
  const text = "a".repeat(cut - 1) + "😀" + "a".repeat(100);
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text(text),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  const { content } = editReply.mock.calls[0].arguments[0] as {
    content: string;
  };
  assert.ok(content.length <= 2000);
  assert.ok(content.isWellFormed());
  assert.ok(content.endsWith("(長いので以降を省いた。)"));
});

test("切れ目の直前が上位サロゲートの両端の値でも 1 つ手前で切る", async () => {
  const notice = "\n(長いので以降を省いた。)";
  const cut = 2000 - notice.length;
  for (const char of ["\u{10000}", "\u{10FFFF}"]) {
    const text = "a".repeat(cut - 1) + char + "a".repeat(100);
    const app = new Commands<Env>().command("ping", "疎通", async (c) =>
      c.text(text),
    );
    const { handle } = setup(app);
    const { interaction, editReply } = fakeInteraction();

    await handle(interaction);

    const { content } = editReply.mock.calls[0].arguments[0] as {
      content: string;
    };
    assert.ok(content.isWellFormed(), `U+${char.codePointAt(0)?.toString(16)}`);
    assert.ok(content.length <= 2000);
  }
});

test("2000 文字ちょうどの応答は切り詰めない", async () => {
  const text = "あ".repeat(2000);
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text(text),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], { content: text });
});

test("getSubcommandGroup は必須にせずに呼び、getString は必須で呼ぶ", async () => {
  const app = new Commands<Env>().command(
    "ping",
    "疎通",
    [{ name: "name", description: "名前" }],
    async (c) => c.text(c.option("name")),
  );
  const { handle } = setup(app);
  const { interaction } = fakeInteraction();
  const getSubcommandGroup = mock.fn((_required: boolean) => null);
  const getString = mock.fn((_name: string, _required: boolean) => "v");
  interaction.options.getSubcommandGroup = getSubcommandGroup;
  interaction.options.getString = getString;

  await handle(interaction);

  assert.deepEqual(getSubcommandGroup.mock.calls[0].arguments, [false]);
  assert.deepEqual(getString.mock.calls[0].arguments, ["name", true]);
});

// toJSON は未設定の項目を undefined で持つので、見る項目だけ取り出す。
const pickOptions = (options: unknown[]) =>
  (
    options as {
      name: string;
      description: string;
      type: number;
      required: boolean;
    }[]
  ).map(({ name, description, type, required }) => ({
    name,
    description,
    type,
    required,
  }));

const withOption = [{ name: "name", description: "名前" }];

test("引数を宣言すると、トップの階層のサブコマンドに必須の文字列として出る", () => {
  const app = new Commands<Env>().command(
    "a",
    "説明 a",
    withOption,
    async (c) => c.text("a"),
  );

  const { options } = slashCommand("test", "テスト用。", app).definition;

  const sub = options?.[0] as { options: unknown[] };
  assert.deepEqual(pickOptions(sub.options), [
    { name: "name", description: "名前", type: 3, required: true },
  ]);
});

test("引数を宣言すると、グループの中のサブコマンドにも出る", () => {
  const app = new Commands<Env>().route(
    "grp",
    "グループ",
    new Commands<Env>().command("inner", "内側", withOption, async (c) =>
      c.text("x"),
    ),
  );

  const { options } = slashCommand("test", "テスト用。", app).definition;

  const group = options?.[0] as { options: { options: unknown[] }[] };
  assert.deepEqual(pickOptions(group.options[0]?.options ?? []), [
    { name: "name", description: "名前", type: 3, required: true },
  ]);
});

test("c.option は getString の値を返す", async () => {
  const app = new Commands<Env>().command(
    "ping",
    "疎通",
    withOption,
    async (c) => c.text(`got ${c.option("name")}`),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction({
    strings: { name: " v " },
  });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "got  v ",
  });
});

test("宣言に無い名前を読むと失敗の応答を返し、error を 1 行出す", async () => {
  const app = new Commands<Env>().command(
    "ping",
    "疎通",
    withOption,
    async (c) => c.text(c.option("other")),
  );
  const { handle, byLevel } = setup(app);
  const { interaction, editReply } = fakeInteraction({
    strings: { name: "v" },
  });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "処理に失敗した。",
  });
  assert.equal(byLevel("ERROR").length, 1);
});

test("引数を持たないコマンドでは getString を呼ばない", async () => {
  const { handle } = setup(pong);
  const { interaction } = fakeInteraction();
  const getString = mock.fn((_name: string) => "x");
  interaction.options.getString = getString;

  await handle(interaction);

  assert.equal(getString.mock.callCount(), 0);
});

test("大文字の引数名を宣言すると slashCommand が throw する", () => {
  const app = new Commands<Env>().command(
    "a",
    "説明",
    [{ name: "Name", description: "名前" }],
    async (c) => c.text("a"),
  );

  assert.throws(() => slashCommand("test", "テスト用。", app));
});

test("c.place: channel なら channel、thread なら親付きの thread、channel が null なら channel", async () => {
  const seen: unknown[] = [];
  const app = new Commands<Env>().command("ping", "疎通", async (c) => {
    seen.push(c.place);
    return c.text("pong");
  });
  const { handle } = setup(app);

  await handle(
    fakeInteraction({
      channelId: "c1",
      channel: { isThread: () => false, type: 0 },
    }).interaction,
  );
  await handle(
    fakeInteraction({
      channelId: "t1",
      channel: { isThread: () => true, parentId: "p1", type: 0 },
    }).interaction,
  );
  await handle(fakeInteraction({ channelId: "t2", channel: null }).interaction);

  assert.deepEqual(seen, [
    { kind: "channel", channelId: "c1", voice: false },
    { kind: "thread", threadId: "t1", parentId: "p1" },
    { kind: "channel", channelId: "t2", voice: false },
  ]);
});

test("after は editReply の後に 1 回だけ呼ばれる", async () => {
  const order: string[] = [];
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text("pong", { after: () => order.push("after") }),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();
  editReply.mock.mockImplementation(async () => {
    order.push("editReply");
  });

  await handle(interaction);

  assert.deepEqual(order, ["editReply", "after"]);
});

test("editReply が reject しても after は 1 回呼ばれる", async () => {
  const after = mock.fn(() => {});
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text("pong", { after }),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();
  editReply.mock.mockImplementation(async () => {
    throw new Error("送信失敗");
  });

  await handle(interaction).catch(() => {});

  assert.equal(after.mock.callCount(), 1);
});

test("処理が reject したら after は呼ばれない", async () => {
  const after = mock.fn(() => {});
  const app = new Commands<Env>().command("ping", "疎通", async (c) => {
    c.text("pong", { after });
    throw new Error("失敗");
  });
  const { handle } = setup(app);
  const { interaction } = fakeInteraction();

  await handle(interaction);

  assert.equal(after.mock.callCount(), 0);
});

test("after が throw したら error を 1 行出し、外へ漏らさない", async () => {
  const app = new Commands<Env>().command("ping", "疎通", async (c) =>
    c.text("pong", {
      after: () => {
        throw new Error("after の失敗");
      },
    }),
  );
  const { handle, byLevel } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  assert.equal(editReply.mock.callCount(), 1);
  assert.equal(byLevel("ERROR").length, 1);
});

type FakeAutocompleteOptions = {
  commandName?: string;
  subcommand?: string;
  group?: string | null;
  focused?: { name: string; value: string };
  respond?: (choices: unknown) => Promise<void>;
};

function fakeAutocomplete(options: FakeAutocompleteOptions = {}) {
  const respond = mock.fn(options.respond ?? (async (_choices: unknown) => {}));
  const deferReply = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    type: InteractionType.ApplicationCommandAutocomplete,
    commandName: options.commandName ?? "test",
    isChatInputCommand: () => false,
    isAutocomplete: () => true,
    responded: false,
    options: {
      getSubcommandGroup: () => options.group ?? null,
      getSubcommand: () => options.subcommand ?? "find",
      getFocused: () => options.focused ?? { name: "name", value: "" },
    },
    respond,
    deferReply,
  };
  return { interaction, respond, deferReply };
}

function candidateApp(candidates: (env: Env) => readonly Candidate[]) {
  return new Commands<Env>().command(
    "find",
    "探す。",
    [{ name: "name", description: "名前。", candidates }],
    async (c) => c.text("found"),
  );
}

const values = (...names: string[]): Candidate[] =>
  names.map((value) => ({ value }));

const choicesOf = (respond: { mock: { calls: { arguments: unknown[] }[] } }) =>
  respond.mock.calls[0].arguments[0];

test("candidates を持つ option の定義に autocomplete が出て、持たない option には出ない", () => {
  const app = new Commands<Env>().command(
    "find",
    "探す。",
    [
      { name: "with", description: "あり。", candidates: () => [] },
      { name: "without", description: "なし。" },
    ],
    async (c) => c.text("found"),
  );
  const definition = slashCommand("test", "テスト用。", app).definition;
  const options = (
    (definition.options ?? [])[0] as unknown as {
      options: { name: string; autocomplete?: boolean }[];
    }
  ).options;
  assert.equal(options.find((o) => o.name === "with")?.autocomplete, true);
  assert.equal(
    options.find((o) => o.name === "without")?.autocomplete,
    undefined,
  );
});

test("autocomplete は入力値に部分一致する候補だけを返す (大文字小文字を区別しない)", async () => {
  const { handle } = setup(
    candidateApp(() => values("Morning", "night", "mourn")),
  );
  const { interaction, respond } = fakeAutocomplete({
    focused: { name: "name", value: "MOR" },
  });

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), [{ name: "Morning", value: "Morning" }]);
});

test("autocomplete は入力が空なら全件を返す", async () => {
  const { handle } = setup(candidateApp(() => values("b", "a")));
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), [
    { name: "b", value: "b" },
    { name: "a", value: "a" },
  ]);
});

test("autocomplete は 26 件以上あれば 25 件で切る", async () => {
  const names = Array.from({ length: 30 }, (_, i) => `n${i}`);
  const { handle } = setup(candidateApp(() => values(...names)));
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  const choices = choicesOf(respond) as { name: string }[];
  assert.equal(choices.length, 25);
  assert.equal(choices[0].name, "n0");
  assert.equal(choices[24].name, "n24");
});

test("autocomplete は 100 文字を超える名前を落とす", async () => {
  const long = "a".repeat(101);
  const ok = "a".repeat(100);
  const { handle } = setup(candidateApp(() => values(long, ok)));
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), [{ name: ok, value: ok }]);
});

test("autocomplete は description があれば表示名を `<value> — <description>` にし、value は変えない", async () => {
  const { handle } = setup(
    candidateApp(() => [{ value: "daily", description: "毎日の確認" }]),
  );
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), [
    { name: "daily — 毎日の確認", value: "daily" },
  ]);
});

test("autocomplete の絞り込みは value だけに当たり、description には当たらない", async () => {
  const { handle } = setup(
    candidateApp(() => [{ value: "daily", description: "weather" }]),
  );
  const { interaction, respond } = fakeAutocomplete({
    focused: { name: "name", value: "weather" },
  });

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), []);
});

test("autocomplete は表示名が 100 文字を超えたら 100 文字に収めて … で終え、value は切らない", async () => {
  const { handle } = setup(
    candidateApp(() => [{ value: "daily", description: "あ".repeat(200) }]),
  );
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  const [choice] = choicesOf(respond) as { name: string; value: string }[];
  assert.equal(choice.name.length, 100);
  assert.ok(choice.name.startsWith("daily — あ"));
  assert.ok(choice.name.endsWith("…"));
  assert.equal(choice.value, "daily");
});

test("autocomplete はグループ配下のサブコマンドでも解決する", async () => {
  const app = new Commands<Env>().route(
    "grp",
    "グループ。",
    candidateApp(() => values("x")),
  );
  const { handle } = setup(app);
  const { interaction, respond } = fakeAutocomplete({ group: "grp" });

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), [{ name: "x", value: "x" }]);
});

test("autocomplete は表に無いサブコマンドでは空を返す", async () => {
  const { handle } = setup(candidateApp(() => values("x")));
  const { interaction, respond } = fakeAutocomplete({ subcommand: "nothing" });

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), []);
});

test("autocomplete は candidates を持たない option では空を返す", async () => {
  const app = new Commands<Env>().command(
    "find",
    "探す。",
    [{ name: "name", description: "名前。" }],
    async (c) => c.text("found"),
  );
  const { handle } = setup(app);
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), []);
});

test("autocomplete は candidates が例外を投げたら ERROR を 1 行出して空を返す", async () => {
  const { handle, byLevel } = setup(
    candidateApp(() => {
      throw new Error("失敗");
    }),
  );
  const { interaction, respond } = fakeAutocomplete({
    focused: { name: "name", value: "secret" },
  });

  await handle(interaction);

  assert.deepEqual(choicesOf(respond), []);
  assert.equal(byLevel("ERROR").length, 1);
  assert.doesNotMatch(JSON.stringify(byLevel("ERROR")), /secret/);
});

test("autocomplete は respond が失敗しても握りつぶさず ERROR を 1 行出す", async () => {
  const { handle, byLevel } = setup(candidateApp(() => values("x")));
  let first = true;
  const { interaction, respond } = fakeAutocomplete({
    respond: async () => {
      if (first) {
        first = false;
        throw new Error("送れない");
      }
    },
  });

  await handle(interaction);

  assert.equal(respond.mock.callCount(), 2);
  assert.equal(byLevel("ERROR").length, 1);
});

test("autocomplete は deferReply を呼ばない", async () => {
  const { handle } = setup(candidateApp(() => values("x")));
  const { interaction, deferReply } = fakeAutocomplete();

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
});

test("別名の command の autocomplete は respond せず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(candidateApp(() => values("x")));
  const { interaction, respond } = fakeAutocomplete({ commandName: "other" });

  await handle(interaction);

  assert.equal(respond.mock.callCount(), 0);
  assert.equal(byLevel("WARN").length, 1);
});
