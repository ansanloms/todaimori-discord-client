import { inspect } from "node:util";
import { expect, mock, test } from "bun:test";
import { InteractionType, MessageFlags } from "discord.js";
import { slashCommand } from "./slash.ts";
import type { Candidate, Command, Commands } from "./slash.ts";
import { recordingLogger } from "../testing/logger.ts";
import type { Logger } from "../logging/logging.ts";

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
  const deferReply = mock(async (_options: unknown) => {});
  const editReply = mock(async (_options: unknown) => {});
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

const build = (commands: Commands<Env>, groups: Record<string, string> = {}) =>
  slashCommand("test", "テスト用。", [commands], groups);

function setup(commands: Commands<Env>) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = build(commands, { grp: "グループ" }).handler({
    logger,
    label: "env-1",
  });
  return { handle, linesOf };
}

// ping だけを持つ表。
const ping = (
  handler: (
    c: Parameters<Command<Env>["handler"]>[0],
  ) => ReturnType<Command<Env>["handler"]>,
): Commands<Env> => ({ ping: { description: "疎通", handler } });

const pong = ping(async (c) => c.text("pong"));

test("definition に表のサブコマンドとグループが表の順で出る", () => {
  const command = (description: string): Command<Env> => ({
    description,
    handler: async (c) => c.text("x"),
  });

  const { options } = build(
    {
      a: command("説明 a"),
      "grp b": command("説明 b"),
      c: command("説明 c"),
      "grp d": command("説明 d"),
    },
    { grp: "グループ説明" },
  ).definition;

  type Node = { name: string; description: string; options?: Node[] };
  const pick = (nodes: Node[]): unknown[] =>
    nodes.map((n) => [n.name, n.description, pick(n.options ?? [])]);
  expect(pick(options as unknown as Node[])).toStrictEqual([
    ["a", "説明 a", []],
    [
      "grp",
      "グループ説明",
      [
        ["b", "説明 b", []],
        ["d", "説明 d", []],
      ],
    ],
    ["c", "説明 c", []],
  ]);
});

const plain: Command<Env> = {
  description: "説明",
  handler: async (c) => c.text("x"),
};

test("説明の無いグループがあれば slashCommand が throw する", () => {
  expect(() => build({ "grp a": plain })).toThrow("グループの説明が無い: grp");
});

test("複数の表が同じ鍵を宣言すると slashCommand が throw する", () => {
  expect(() =>
    slashCommand("test", "テスト用。", [{ a: plain }, { a: plain }], {}),
  ).toThrow("同じ鍵が 2 度宣言されている: a");
});

test("コマンドとグループが同じ名前だと、宣言の順によらず slashCommand が throw する", () => {
  const message = "コマンドとグループが同じ名前である: grp";
  const groups = { grp: "グループ" };

  expect(() => build({ grp: plain, "grp a": plain }, groups)).toThrow(message);
  expect(() => build({ "grp a": plain, grp: plain }, groups)).toThrow(message);
});

test("鍵が 3 語以上あれば slashCommand が throw する", () => {
  expect(() => build({ "grp a b": plain }, { grp: "グループ" })).toThrow(
    "鍵が 3 語以上ある: grp a b",
  );
});

test("slash command 以外は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, linesOf } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction({
    chatInput: false,
  });

  await handle(interaction);

  expect(deferReply.mock.calls.length).toBe(0);
  expect(editReply.mock.calls.length).toBe(0);
  expect(linesOf("warn").length).toBe(1);
});

test("別名の command は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, linesOf } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction({
    commandName: "other",
  });

  await handle(interaction);

  expect(deferReply.mock.calls.length).toBe(0);
  expect(editReply.mock.calls.length).toBe(0);
  expect(linesOf("warn").length).toBe(1);
});

test("一致したサブコマンドの処理が c.env を受けて呼ばれる", async () => {
  const seen: unknown[] = [];
  const app = ping(async (c) => {
    seen.push(c.env.label);
    return c.text("pong");
  });
  const { handle } = setup(app);
  const { interaction } = fakeInteraction({ channelId: "channel-9" });

  await handle(interaction);

  expect(seen).toStrictEqual(["env-1"]);
});

test("グループの下のサブコマンドも呼ばれる", async () => {
  const app: Commands<Env> = {
    "grp inner": {
      description: "内側",
      handler: async (c) => c.text("inner!"),
    },
  };
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction({
    group: "grp",
    subcommand: "inner",
  });

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "inner!",
  });
});

test("ephemeral で defer し、処理の応答を editReply で返す", async () => {
  const { handle } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction();

  await handle(interaction);

  expect(deferReply.mock.calls[0][0]).toStrictEqual({
    flags: MessageFlags.Ephemeral,
  });
  expect(editReply.mock.calls[0][0]).toStrictEqual({ content: "pong" });
});

test("処理が reject しても、失敗の応答を返し、error を 1 行出して外へ漏らさない", async () => {
  const app = ping(async () => {
    throw new Error("接続できない");
  });
  const { handle, linesOf } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "処理に失敗した。",
  });
  expect(linesOf("error").length).toBe(1);
});

test("宣言に無いサブコマンドは未対応の旨を返す", async () => {
  const { handle, linesOf } = setup(pong);
  const { interaction, editReply } = fakeInteraction({ subcommand: "unknown" });

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "未対応のサブコマンドである。",
  });
  expect(editReply.mock.calls.length).toBe(1);
  expect(linesOf("error").length).toBe(0);
});

test("2000 文字を超える応答は上限に収め、末尾に省いた旨を付ける", async () => {
  const app = ping(async (c) => c.text("あ".repeat(2001)));
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  const { content } = editReply.mock.calls[0][0] as {
    content: string;
  };
  expect(content.length).toBe(2000);
  expect(content.endsWith("(長いので以降を省いた。)")).toBe(true);
});

test("切れ目がサロゲートペアの途中に当たる応答は 1 つ手前で切る", async () => {
  const notice = "\n(長いので以降を省いた。)";
  const cut = 2000 - notice.length;
  // 絵文字の上位サロゲートがちょうど切れ目の直前に来る。
  const text = "a".repeat(cut - 1) + "😀" + "a".repeat(100);
  const app = ping(async (c) => c.text(text));
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  const { content } = editReply.mock.calls[0][0] as {
    content: string;
  };
  expect(content.length <= 2000).toBe(true);
  expect(content.isWellFormed()).toBe(true);
  expect(content.endsWith("(長いので以降を省いた。)")).toBe(true);
});

test("切れ目の直前が上位サロゲートの両端の値でも 1 つ手前で切る", async () => {
  const notice = "\n(長いので以降を省いた。)";
  const cut = 2000 - notice.length;
  for (const char of ["\u{10000}", "\u{10FFFF}"]) {
    const text = "a".repeat(cut - 1) + char + "a".repeat(100);
    const app = ping(async (c) => c.text(text));
    const { handle } = setup(app);
    const { interaction, editReply } = fakeInteraction();

    await handle(interaction);

    const { content } = editReply.mock.calls[0][0] as {
      content: string;
    };
    expect(
      content.isWellFormed(),
      `U+${char.codePointAt(0)?.toString(16)}`,
    ).toBe(true);
    expect(content.length <= 2000).toBe(true);
  }
});

test("2000 文字ちょうどの応答は切り詰めない", async () => {
  const text = "あ".repeat(2000);
  const app = ping(async (c) => c.text(text));
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({ content: text });
});

// name を引数に持つ ping だけの表。
const echo = (
  handler: Extract<Command<Env>, { option: object }>["handler"] = async (
    c,
    name,
  ) => c.text(`got ${name}`),
): Commands<Env> => ({
  ping: {
    description: "疎通",
    option: { name: "name", description: "名前", candidates: () => [] },
    handler,
  },
});

test("getSubcommandGroup は必須にせずに呼び、getString は必須で呼ぶ", async () => {
  const app = echo();
  const { handle } = setup(app);
  const { interaction } = fakeInteraction();
  const getSubcommandGroup = mock((_required: boolean) => null);
  const getString = mock((_name: string, _required: boolean) => "v");
  interaction.options.getSubcommandGroup = getSubcommandGroup;
  interaction.options.getString = getString;

  await handle(interaction);

  expect(getSubcommandGroup.mock.calls[0]).toStrictEqual([false]);
  expect(getString.mock.calls[0]).toStrictEqual(["name", true]);
});

test("option は、階層を問わず必須の文字列の autocomplete として定義に出る", () => {
  const command: Command<Env> = {
    description: "説明",
    option: { name: "name", description: "名前", candidates: () => [] },
    handler: async (c, name) => c.text(name),
  };

  const { options } = build(
    { a: command, "grp inner": command },
    { grp: "グループ" },
  ).definition;

  type Node = { options: Record<string, unknown>[] };
  const [top, group] = options as unknown as [Node, { options: [Node] }];
  for (const sub of [top, group.options[0]]) {
    expect(sub.options).toHaveLength(1);
    expect(sub.options[0]).toMatchObject({
      name: "name",
      description: "名前",
      type: 3,
      required: true,
      autocomplete: true,
    });
  }
});

test("handler の第 2 引数に getString の値が渡る", async () => {
  const { handle } = setup(echo());
  const { interaction, editReply } = fakeInteraction({
    strings: { name: " v " },
  });

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "got  v ",
  });
});

test("getString が throw したら handler を呼ばずに失敗の応答を返し、error を 1 行出す", async () => {
  const handler = mock(async () => ({ content: "x" }));
  const { handle, linesOf } = setup(echo(handler));
  const { interaction, editReply } = fakeInteraction();
  interaction.options.getString = () => {
    throw new Error("引数が無い");
  };

  await handle(interaction);

  expect(handler.mock.calls.length).toBe(0);
  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "処理に失敗した。",
  });
  expect(linesOf("error").length).toBe(1);
});

test("引数を持たないコマンドでは getString を呼ばない", async () => {
  const { handle } = setup(pong);
  const { interaction } = fakeInteraction();
  const getString = mock((_name: string) => "x");
  interaction.options.getString = getString;

  await handle(interaction);

  expect(getString.mock.calls.length).toBe(0);
});

test("大文字の引数名を宣言すると slashCommand が throw する", () => {
  const app: Commands<Env> = {
    a: {
      description: "説明",
      option: { name: "Name", description: "名前", candidates: () => [] },
      handler: async (c, name) => c.text(name),
    },
  };

  expect(() => build(app)).toThrow();
});

test("c.place: channel なら channel、thread なら親付きの thread、channel が null なら channel", async () => {
  const seen: unknown[] = [];
  const app = ping(async (c) => {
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

  expect(seen).toStrictEqual([
    { kind: "channel", channelId: "c1", voice: false },
    { kind: "thread", threadId: "t1", parentId: "p1" },
    { kind: "channel", channelId: "t2", voice: false },
  ]);
});

test("after は editReply の後に 1 回だけ呼ばれる", async () => {
  const order: string[] = [];
  const app = ping(async (c) =>
    c.text("pong", { after: () => order.push("after") }),
  );
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();
  editReply.mockImplementation(async () => {
    order.push("editReply");
  });

  await handle(interaction);

  expect(order).toStrictEqual(["editReply", "after"]);
});

test("editReply が reject しても after は 1 回呼ばれる", async () => {
  const after = mock(() => {});
  const app = ping(async (c) => c.text("pong", { after }));
  const { handle } = setup(app);
  const { interaction, editReply } = fakeInteraction();
  editReply.mockImplementation(async () => {
    throw new Error("送信失敗");
  });

  await handle(interaction).catch(() => {});

  expect(after.mock.calls.length).toBe(1);
});

test("処理が reject したら after は呼ばれない", async () => {
  const after = mock(() => {});
  const app = ping(async (c) => {
    c.text("pong", { after });
    throw new Error("失敗");
  });
  const { handle } = setup(app);
  const { interaction } = fakeInteraction();

  await handle(interaction);

  expect(after.mock.calls.length).toBe(0);
});

test("after が throw したら error を 1 行出し、外へ漏らさない", async () => {
  const app = ping(async (c) =>
    c.text("pong", {
      after: () => {
        throw new Error("after の失敗");
      },
    }),
  );
  const { handle, linesOf } = setup(app);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls.length).toBe(1);
  expect(linesOf("error").length).toBe(1);
});

type FakeAutocompleteOptions = {
  commandName?: string;
  subcommand?: string;
  group?: string | null;
  focused?: { name: string; value: string };
  respond?: (choices: unknown) => Promise<void>;
};

function fakeAutocomplete(options: FakeAutocompleteOptions = {}) {
  const respond = mock(options.respond ?? (async (_choices: unknown) => {}));
  const deferReply = mock(async (_options: unknown) => {});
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

function candidateApp(
  candidates: (env: Env) => readonly Candidate[],
  key = "find",
): Commands<Env> {
  return {
    [key]: {
      description: "探す。",
      option: { name: "name", description: "名前。", candidates },
      handler: async (c, name) => c.text(name),
    },
  };
}

const values = (...names: string[]): Candidate[] =>
  names.map((value) => ({ value }));

const choicesOf = (respond: { mock: { calls: unknown[][] } }) =>
  respond.mock.calls[0][0];

test("autocomplete は入力値に部分一致する候補だけを返す (大文字小文字を区別しない)", async () => {
  const { handle } = setup(
    candidateApp(() => values("Morning", "night", "mourn")),
  );
  const { interaction, respond } = fakeAutocomplete({
    focused: { name: "name", value: "MOR" },
  });

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([
    { name: "Morning", value: "Morning" },
  ]);
});

test("autocomplete は入力が空なら全件を返す", async () => {
  const { handle } = setup(candidateApp(() => values("b", "a")));
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([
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
  expect(choices.length).toBe(25);
  expect(choices[0].name).toBe("n0");
  expect(choices[24].name).toBe("n24");
});

test("autocomplete は 100 文字を超える名前を落とす", async () => {
  const long = "a".repeat(101);
  const ok = "a".repeat(100);
  const { handle } = setup(candidateApp(() => values(long, ok)));
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([{ name: ok, value: ok }]);
});

test("autocomplete は description があれば表示名を `<value> — <description>` にし、value は変えない", async () => {
  const { handle } = setup(
    candidateApp(() => [{ value: "daily", description: "毎日の確認" }]),
  );
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([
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

  expect(choicesOf(respond)).toStrictEqual([]);
});

test("autocomplete は表示名が 100 文字を超えたら 100 文字に収めて … で終え、value は切らない", async () => {
  const { handle } = setup(
    candidateApp(() => [{ value: "daily", description: "あ".repeat(200) }]),
  );
  const { interaction, respond } = fakeAutocomplete();

  await handle(interaction);

  const [choice] = choicesOf(respond) as { name: string; value: string }[];
  expect(choice.name.length).toBe(100);
  expect(choice.name.startsWith("daily — あ")).toBe(true);
  expect(choice.name.endsWith("…")).toBe(true);
  expect(choice.value).toBe("daily");
});

test("autocomplete はグループ配下のサブコマンドでも解決する", async () => {
  const { handle } = setup(candidateApp(() => values("x"), "grp find"));
  const { interaction, respond } = fakeAutocomplete({ group: "grp" });

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([{ name: "x", value: "x" }]);
});

test("autocomplete は表に無いサブコマンドでは空を返す", async () => {
  const { handle } = setup(candidateApp(() => values("x")));
  const { interaction, respond } = fakeAutocomplete({ subcommand: "nothing" });

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([]);
});

test("autocomplete は option を持たないサブコマンドでは空を返す", async () => {
  const { handle } = setup(pong);
  const { interaction, respond } = fakeAutocomplete({ subcommand: "ping" });

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([]);
});

test("autocomplete は candidates が例外を投げたら ERROR を 1 行出して空を返す", async () => {
  const { handle, linesOf } = setup(
    candidateApp(() => {
      throw new Error("失敗");
    }),
  );
  const { interaction, respond } = fakeAutocomplete({
    focused: { name: "name", value: "secret" },
  });

  await handle(interaction);

  expect(choicesOf(respond)).toStrictEqual([]);
  expect(linesOf("error").length).toBe(1);
  expect(inspect(linesOf("error"), { depth: Infinity })).not.toMatch(/secret/);
});

test("autocomplete は respond が失敗しても握りつぶさず ERROR を 1 行出す", async () => {
  const { handle, linesOf } = setup(candidateApp(() => values("x")));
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

  expect(respond.mock.calls.length).toBe(2);
  expect(linesOf("error").length).toBe(1);
});

test("autocomplete は deferReply を呼ばない", async () => {
  const { handle } = setup(candidateApp(() => values("x")));
  const { interaction, deferReply } = fakeAutocomplete();

  await handle(interaction);

  expect(deferReply.mock.calls.length).toBe(0);
});

test("別名の command の autocomplete は respond せず、警告を 1 行出す", async () => {
  const { handle, linesOf } = setup(candidateApp(() => values("x")));
  const { interaction, respond } = fakeAutocomplete({ commandName: "other" });

  await handle(interaction);

  expect(respond.mock.calls.length).toBe(0);
  expect(linesOf("warn").length).toBe(1);
});
