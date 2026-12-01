import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType, MessageFlags } from "discord.js";
import { Commands, slashCommand } from "./slash.ts";
import { createLogger } from "../logger.ts";
import type { Logger } from "../logger.ts";

type Env = { logger: Logger; label: string };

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
    commandName: options.commandName ?? "test",
    isChatInputCommand: () => chatInput,
    options: {
      getSubcommandGroup: () => options.group ?? null,
      getSubcommand: () => options.subcommand ?? "ping",
    },
    deferReply,
    editReply,
  };
  return { interaction, deferReply, editReply };
}

function setup(app: Commands<Env>) {
  const { logger, byLevel } = setupLogger();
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
  assert.equal(byLevel("warn").length, 1);
});

test("別名の command は defer も応答もせず、警告を 1 行出す", async () => {
  const { handle, byLevel } = setup(pong);
  const { interaction, deferReply, editReply } = fakeInteraction({
    commandName: "other",
  });

  await handle(interaction);

  assert.equal(deferReply.mock.callCount(), 0);
  assert.equal(editReply.mock.callCount(), 0);
  assert.equal(byLevel("warn").length, 1);
});

test("一致したサブコマンドの処理が c.env と c.channelId を受けて呼ばれる", async () => {
  const seen: unknown[] = [];
  const app = new Commands<Env>().command("ping", "疎通", async (c) => {
    seen.push([c.env.label, c.channelId]);
    return c.text("pong");
  });
  const { handle } = setup(app);
  const { interaction } = fakeInteraction({ channelId: "channel-9" });

  await handle(interaction);

  assert.deepEqual(seen, [["env-1", "channel-9"]]);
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
  assert.equal(byLevel("error").length, 1);
});

test("宣言に無いサブコマンドは未対応の旨を返す", async () => {
  const { handle } = setup(pong);
  const { interaction, editReply } = fakeInteraction({ subcommand: "unknown" });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "未対応のサブコマンドである。",
  });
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
