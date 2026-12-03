import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType, MessageFlags } from "discord.js";
import { Commands, slashCommand } from "./slash.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { Logger } from "../logger.ts";

type Env = { logger: Logger; label: string };

type FakeOptions = {
  chatInput?: boolean;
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
    channel: options.channel ?? null,
    commandName: options.commandName ?? "test",
    isChatInputCommand: () => chatInput,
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
      channel: { isThread: () => false },
    }).interaction,
  );
  await handle(
    fakeInteraction({
      channelId: "t1",
      channel: { isThread: () => true, parentId: "p1" },
    }).interaction,
  );
  await handle(fakeInteraction({ channelId: "t2", channel: null }).interaction);

  assert.deepEqual(seen, [
    { kind: "channel", channelId: "c1" },
    { kind: "thread", threadId: "t1", parentId: "p1" },
    { kind: "channel", channelId: "t2" },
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
