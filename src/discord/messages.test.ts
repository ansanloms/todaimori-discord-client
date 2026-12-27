import { inspect } from "node:util";
import { expect, mock, test } from "bun:test";
import { createMessageEntry } from "./messages.ts";
import type { IncomingMessage } from "./messages.ts";
import { recordingLogger } from "../testing/logger.ts";

const allowed = { guildId: "guild-1", userIds: ["user-1"] };
const BOT_ID = "bot-1";

type FakeOptions = {
  system?: boolean;
  bot?: boolean;
  userId?: string;
  guildId?: string | null;
  content?: string;
  thread?: { parentId: string | null };
  mentionedIds?: string[];
  mentionedRoleIds?: string[];
  // 省略は bot のロール無し。"no-me" は guild.members.me が null。
  botRoleId?: string | "no-me";
  attachments?: {
    name: string;
    contentType: string | null;
    size: number;
    url: string;
  }[];
};

function fakeMessage(options: FakeOptions = {}) {
  const message: any = {
    id: "msg-1",
    system: options.system ?? false,
    author: { bot: options.bot ?? false, id: options.userId ?? "user-1" },
    guildId: options.guildId === undefined ? "guild-1" : options.guildId,
    channelId: "chan-1",
    content: options.content ?? "こんにちは",
    channel: options.thread
      ? { isThread: () => true, parentId: options.thread.parentId, type: 11 }
      : { isThread: () => false, type: 0 },
    attachments: new Map(
      (options.attachments ?? []).map((a, i) => [String(i), a]),
    ),
    client: { user: { id: BOT_ID } },
    mentions: {
      users: new Set(options.mentionedIds ?? []),
      roles: new Set(options.mentionedRoleIds ?? []),
    },
    guild: {
      members: {
        me:
          options.botRoleId === "no-me"
            ? null
            : {
                roles: {
                  botRole:
                    options.botRoleId === undefined
                      ? null
                      : { id: options.botRoleId },
                },
              },
      },
    },
  };
  return message;
}

async function run(options: FakeOptions, allowedOverride = allowed) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_message: IncomingMessage) => {});
  await createMessageEntry({ allowed: allowedOverride, logger, handle })(
    fakeMessage(options),
  );
  return { handle, linesOf };
}

test("通る発言は handle に渡る", async () => {
  const { handle } = await run({});

  expect(handle.mock.calls.length).toBe(1);
  expect(handle.mock.calls[0][0]).toStrictEqual({
    place: { kind: "channel", channelId: "chan-1", voice: false },
    messageId: "msg-1",
    authorId: "user-1",
    text: "こんにちは",
    mentioned: false,
    attachments: [],
  });
});

test("添付は並び順のまま IncomingAttachment に写る", async () => {
  const attachments = [
    { name: "a.png", contentType: "image/png", size: 10, url: "https://x/a" },
    { name: "b.bin", contentType: null, size: 20, url: "https://x/b" },
  ];
  const { handle } = await run({ attachments });

  expect(handle.mock.calls[0][0].attachments).toStrictEqual(attachments);
});

test("system message は handle に渡さない", async () => {
  const { handle } = await run({ system: true });

  expect(handle.mock.calls.length).toBe(0);
});

test("別ギルド・別ユーザー・DM は handle に渡さず、debug に理由を出す", async () => {
  const cases: [FakeOptions, string][] = [
    [{ guildId: "guild-2" }, "guild"],
    [{ userId: "user-2" }, "user"],
    [{ guildId: null }, "guild"],
  ];
  for (const [options, reason] of cases) {
    const { handle, linesOf } = await run(options);

    expect(handle.mock.calls.length, reason).toBe(0);
    expect(linesOf("warn").length, reason).toBe(0);
    expect(
      linesOf("debug")[0]?.context["todaimori.authorization.denial_reason"],
    ).toBe(reason);
  }
});

test("発言者の ID が handle に渡る", async () => {
  const { handle } = await run({ bot: true, userId: "user-1" });

  const message = handle.mock.calls[0][0];
  expect(message.authorId).toBe("user-1");
});

test("発言者が bot でも、ギルドとユーザーが許可と一致すれば handle に渡る", async () => {
  const { handle } = await run({ bot: true });

  expect(handle.mock.calls.length).toBe(1);
});

test("発言者が自分 (BOT_ID) なら handle に渡さず、debug を出す", async () => {
  const { handle, linesOf } = await run({ userId: BOT_ID });

  expect(handle.mock.calls.length).toBe(0);
  expect(linesOf("warn").length).toBe(0);
  expect(linesOf("debug")[0]?.msg).toBe("自分の発言を無視した。");
});

test("許可するユーザが BOT_ID と同じ設定でも、自分の発言は handle に渡さない", async () => {
  const { handle, linesOf } = await run(
    { userId: BOT_ID, bot: true },
    { guildId: "guild-1", userIds: [BOT_ID] },
  );

  expect(handle.mock.calls.length).toBe(0);
  expect(linesOf("debug")[0]?.msg).toBe("自分の発言を無視した。");
});

test("thread の場所は threadId と parentId を持つ", async () => {
  const { handle } = await run({ thread: { parentId: "parent-1" } });

  expect(handle.mock.calls[0][0].place).toStrictEqual({
    kind: "thread",
    threadId: "chan-1",
    parentId: "parent-1",
  });
});

test("親の無い thread は parentId が null になる", async () => {
  const { handle } = await run({ thread: { parentId: null } });

  expect(handle.mock.calls[0][0].place).toStrictEqual({
    kind: "thread",
    threadId: "chan-1",
    parentId: null,
  });
});

test("bot が mentions に入っているときだけ mentioned が真になる", async () => {
  const yes = await run({ mentionedIds: [BOT_ID] });
  const no = await run({ mentionedIds: ["other"] });

  expect(yes.handle.mock.calls[0][0].mentioned).toBe(true);
  expect(no.handle.mock.calls[0][0].mentioned).toBe(false);
});

test("bot への mention を除いて trim し、ほかの人への mention は残す", async () => {
  const cases: [string, string][] = [
    [`<@${BOT_ID}> やって`, "やって"],
    [`<@!${BOT_ID}> やって`, "やって"],
    [`<@${BOT_ID}> a <@!${BOT_ID}> b <@${BOT_ID}>`, "a  b"],
    [`<@${BOT_ID}> <@other> やって`, "<@other> やって"],
    [`<@${BOT_ID}>`, ""],
  ];
  for (const [content, expected] of cases) {
    const { handle } = await run({ content });

    expect(handle.mock.calls[0][0].text, content).toBe(expected);
  }
});

test("bot のロールへの mention だけで mentioned が真になり、表記は本文から除く", async () => {
  const { handle } = await run({
    botRoleId: "role-bot",
    mentionedRoleIds: ["role-bot"],
    content: "<@&role-bot> やって <@&role-bot>",
  });

  const got = handle.mock.calls[0][0];
  expect(got.mentioned).toBe(true);
  expect(got.text).toBe("やって");
});

test("ほかのロールへの mention は mentioned を真にせず、表記も残す", async () => {
  const { handle } = await run({
    botRoleId: "role-bot",
    mentionedRoleIds: ["role-other"],
    content: "<@&role-other> やって",
  });

  const got = handle.mock.calls[0][0];
  expect(got.mentioned).toBe(false);
  expect(got.text).toBe("<@&role-other> やって");
});

test("bot のロールが引けなくても落ちず、ユーザーへの mention だけで判定する", async () => {
  const noRole = await run({
    mentionedIds: [BOT_ID],
    mentionedRoleIds: ["role-bot"],
    content: "<@&role-bot> やって",
  });
  const noMe = await run({ botRoleId: "no-me", mentionedIds: [BOT_ID] });
  const noMeNone = await run({ botRoleId: "no-me", mentionedRoleIds: ["x"] });

  expect(noRole.handle.mock.calls[0][0].mentioned).toBe(true);
  expect(noRole.handle.mock.calls[0][0].text).toBe("<@&role-bot> やって");
  expect(noMe.handle.mock.calls[0][0].mentioned).toBe(true);
  expect(noMeNone.handle.mock.calls[0][0].mentioned).toBe(false);
});

test("handle の例外は error に出して握る", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = async () => {
    throw new Error("boom");
  };

  await createMessageEntry({ allowed, logger, handle })(fakeMessage());

  expect(linesOf("error").length).toBe(1);
});

test("system message は debug の行を 1 つ出す", async () => {
  const { linesOf } = await run({ system: true });

  expect(linesOf("debug").length).toBe(1);
  expect(linesOf("debug")[0].msg).toBe("system message を無視した。");
});

test("通る発言は「発言を受け取った。」を出し、channel の種別と文字数を持ち、本文は載せない", async () => {
  const { linesOf } = await run({ content: "秘密の本文" });

  const lines = linesOf("debug").filter((l) => l.msg === "発言を受け取った。");
  expect(lines.length).toBe(1);
  const attributes = lines[0].context;
  expect(attributes["todaimori.discord.message.id"]).toBe("msg-1");
  expect(attributes["todaimori.discord.channel.id"]).toBe("chan-1");
  expect(attributes["todaimori.discord.channel.kind"]).toBe("channel");
  expect(attributes["todaimori.discord.channel.parent_id"]).toBeUndefined();
  expect(attributes["todaimori.message.text_length"]).toBe(5);
  expect(inspect(lines[0], { depth: Infinity }).includes("秘密の本文")).toBe(
    false,
  );
});

test("thread の「発言を受け取った。」は kind と parent_id を持ち、親が無ければ parent_id を省く", async () => {
  const withParent = await run({ thread: { parentId: "parent-1" } });
  const noParent = await run({ thread: { parentId: null } });

  const a = withParent
    .linesOf("debug")
    .find((l) => l.msg === "発言を受け取った。");
  const b = noParent
    .linesOf("debug")
    .find((l) => l.msg === "発言を受け取った。");
  // thread の発言の channel.id は thread の ID で、親の channel の ID ではない。
  expect(a?.context["todaimori.discord.channel.id"]).toBe("chan-1");
  expect(a?.context["todaimori.discord.channel.kind"]).toBe("thread");
  expect(a?.context["todaimori.discord.channel.parent_id"]).toBe("parent-1");
  expect(b?.context["todaimori.discord.channel.kind"]).toBe("thread");
  expect(b?.context["todaimori.discord.channel.parent_id"]).toBeUndefined();
});

test("mention_kind は bot 本体・bot のロール・両方・無しで user・role・user・none になる", async () => {
  const cases: [FakeOptions, string, boolean][] = [
    [{ mentionedIds: [BOT_ID] }, "user", true],
    [{ botRoleId: "role-bot", mentionedRoleIds: ["role-bot"] }, "role", true],
    [
      {
        botRoleId: "role-bot",
        mentionedIds: [BOT_ID],
        mentionedRoleIds: ["role-bot"],
      },
      "user",
      true,
    ],
    [{ botRoleId: "role-bot", mentionedIds: ["other"] }, "none", false],
  ];
  for (const [options, kind, mentioned] of cases) {
    const { handle, linesOf } = await run(options);

    const line = linesOf("debug").find((l) => l.msg === "発言を受け取った。");
    expect(line?.context["todaimori.discord.message.mention_kind"]).toBe(kind);
    expect(handle.mock.calls[0][0].mentioned).toBe(mentioned);
  }
});

test("text_length は bot への mention を除いた後の長さである", async () => {
  const { linesOf } = await run({ content: `<@${BOT_ID}> やって` });

  const line = linesOf("debug").find((l) => l.msg === "発言を受け取った。");
  expect(line?.context["todaimori.message.text_length"]).toBe(3);
});

test("拒否された発言では「発言を受け取った。」を出さない", async () => {
  const { linesOf } = await run({ userId: "user-2" });

  expect(linesOf("debug").some((l) => l.msg === "発言を受け取った。")).toBe(
    false,
  );
});
