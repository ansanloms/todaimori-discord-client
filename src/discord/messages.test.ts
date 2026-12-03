import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMessageEntry } from "./messages.ts";
import type { IncomingMessage } from "./messages.ts";
import { collectingLogger } from "../testing/logs.ts";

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
      ? { isThread: () => true, parentId: options.thread.parentId }
      : { isThread: () => false },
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
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_message: IncomingMessage) => {});
  await createMessageEntry({ allowed: allowedOverride, logger, handle })(
    fakeMessage(options),
  );
  return { handle, byLevel };
}

test("通る発言は handle に渡る", async () => {
  const { handle } = await run({});

  assert.equal(handle.mock.callCount(), 1);
  assert.deepEqual(handle.mock.calls[0].arguments[0], {
    place: { kind: "channel", channelId: "chan-1" },
    messageId: "msg-1",
    authorId: "user-1",
    authorIsBot: false,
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

  assert.deepEqual(handle.mock.calls[0].arguments[0].attachments, attachments);
});

test("system message は handle に渡さない", async () => {
  const { handle } = await run({ system: true });

  assert.equal(handle.mock.callCount(), 0);
});

test("別ギルド・別ユーザー・DM は handle に渡さず、debug に理由を出す", async () => {
  const cases: [FakeOptions, string][] = [
    [{ guildId: "guild-2" }, "guild"],
    [{ userId: "user-2" }, "user"],
    [{ guildId: null }, "guild"],
  ];
  for (const [options, reason] of cases) {
    const { handle, byLevel } = await run(options);

    assert.equal(handle.mock.callCount(), 0, reason);
    assert.equal(byLevel("WARN").length, 0, reason);
    assert.equal(
      byLevel("DEBUG")[0]?.attributes["todaimori.authorization.denial_reason"],
      reason,
    );
  }
});

test("発言者の ID と bot かどうかが handle に渡る", async () => {
  const { handle } = await run({ bot: true, userId: "user-1" });

  const message = handle.mock.calls[0].arguments[0];
  assert.equal(message.authorId, "user-1");
  assert.equal(message.authorIsBot, true);
});

test("発言者が bot でも、ギルドとユーザーが許可と一致すれば handle に渡る", async () => {
  const { handle } = await run({ bot: true });

  assert.equal(handle.mock.callCount(), 1);
});

test("発言者が自分 (BOT_ID) なら handle に渡さず、debug を出す", async () => {
  const { handle, byLevel } = await run({ userId: BOT_ID });

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(byLevel("WARN").length, 0);
  assert.equal(byLevel("DEBUG")[0]?.body, "自分の発言を無視した。");
});

test("許可するユーザが BOT_ID と同じ設定でも、自分の発言は handle に渡さない", async () => {
  const { handle, byLevel } = await run(
    { userId: BOT_ID, bot: true },
    { guildId: "guild-1", userIds: [BOT_ID] },
  );

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(byLevel("DEBUG")[0]?.body, "自分の発言を無視した。");
});

test("thread の場所は threadId と parentId を持つ", async () => {
  const { handle } = await run({ thread: { parentId: "parent-1" } });

  assert.deepEqual(handle.mock.calls[0].arguments[0].place, {
    kind: "thread",
    threadId: "chan-1",
    parentId: "parent-1",
  });
});

test("親の無い thread は parentId が null になる", async () => {
  const { handle } = await run({ thread: { parentId: null } });

  assert.deepEqual(handle.mock.calls[0].arguments[0].place, {
    kind: "thread",
    threadId: "chan-1",
    parentId: null,
  });
});

test("bot が mentions に入っているときだけ mentioned が真になる", async () => {
  const yes = await run({ mentionedIds: [BOT_ID] });
  const no = await run({ mentionedIds: ["other"] });

  assert.equal(yes.handle.mock.calls[0].arguments[0].mentioned, true);
  assert.equal(no.handle.mock.calls[0].arguments[0].mentioned, false);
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

    assert.equal(handle.mock.calls[0].arguments[0].text, expected, content);
  }
});

test("bot のロールへの mention だけで mentioned が真になり、表記は本文から除く", async () => {
  const { handle } = await run({
    botRoleId: "role-bot",
    mentionedRoleIds: ["role-bot"],
    content: "<@&role-bot> やって <@&role-bot>",
  });

  const got = handle.mock.calls[0].arguments[0];
  assert.equal(got.mentioned, true);
  assert.equal(got.text, "やって");
});

test("ほかのロールへの mention は mentioned を真にせず、表記も残す", async () => {
  const { handle } = await run({
    botRoleId: "role-bot",
    mentionedRoleIds: ["role-other"],
    content: "<@&role-other> やって",
  });

  const got = handle.mock.calls[0].arguments[0];
  assert.equal(got.mentioned, false);
  assert.equal(got.text, "<@&role-other> やって");
});

test("bot のロールが引けなくても落ちず、ユーザーへの mention だけで判定する", async () => {
  const noRole = await run({
    mentionedIds: [BOT_ID],
    mentionedRoleIds: ["role-bot"],
    content: "<@&role-bot> やって",
  });
  const noMe = await run({ botRoleId: "no-me", mentionedIds: [BOT_ID] });
  const noMeNone = await run({ botRoleId: "no-me", mentionedRoleIds: ["x"] });

  assert.equal(noRole.handle.mock.calls[0].arguments[0].mentioned, true);
  assert.equal(
    noRole.handle.mock.calls[0].arguments[0].text,
    "<@&role-bot> やって",
  );
  assert.equal(noMe.handle.mock.calls[0].arguments[0].mentioned, true);
  assert.equal(noMeNone.handle.mock.calls[0].arguments[0].mentioned, false);
});

test("handle の例外は error に出して握る", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = async () => {
    throw new Error("boom");
  };

  await createMessageEntry({ allowed, logger, handle })(fakeMessage());

  assert.equal(byLevel("ERROR").length, 1);
});

test("system message は debug の行を 1 つ出す", async () => {
  const { byLevel } = await run({ system: true });

  assert.equal(byLevel("DEBUG").length, 1);
  assert.equal(byLevel("DEBUG")[0].body, "system message を無視した。");
});

test("通る発言は「発言を受け取った。」を出し、channel の種別と文字数を持ち、本文は載せない", async () => {
  const { byLevel } = await run({ content: "秘密の本文" });

  const lines = byLevel("DEBUG").filter((l) => l.body === "発言を受け取った。");
  assert.equal(lines.length, 1);
  const attributes = lines[0].attributes;
  assert.equal(attributes["todaimori.discord.message.id"], "msg-1");
  assert.equal(attributes["todaimori.discord.channel.id"], "chan-1");
  assert.equal(attributes["todaimori.discord.channel.kind"], "channel");
  assert.equal("todaimori.discord.channel.parent_id" in attributes, false);
  assert.equal(attributes["todaimori.message.text_length"], 5);
  assert.equal(JSON.stringify(lines[0]).includes("秘密の本文"), false);
});

test("thread の「発言を受け取った。」は kind と parent_id を持ち、親が無ければ parent_id を省く", async () => {
  const withParent = await run({ thread: { parentId: "parent-1" } });
  const noParent = await run({ thread: { parentId: null } });

  const a = withParent
    .byLevel("DEBUG")
    .find((l) => l.body === "発言を受け取った。");
  const b = noParent
    .byLevel("DEBUG")
    .find((l) => l.body === "発言を受け取った。");
  // thread の発言の channel.id は thread の ID で、親の channel の ID ではない。
  assert.equal(a?.attributes["todaimori.discord.channel.id"], "chan-1");
  assert.equal(a?.attributes["todaimori.discord.channel.kind"], "thread");
  assert.equal(
    a?.attributes["todaimori.discord.channel.parent_id"],
    "parent-1",
  );
  assert.equal(b?.attributes["todaimori.discord.channel.kind"], "thread");
  assert.equal(
    "todaimori.discord.channel.parent_id" in (b?.attributes ?? {}),
    false,
  );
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
    const { handle, byLevel } = await run(options);

    const line = byLevel("DEBUG").find((l) => l.body === "発言を受け取った。");
    assert.equal(
      line?.attributes["todaimori.discord.message.mention_kind"],
      kind,
    );
    assert.equal(handle.mock.calls[0].arguments[0].mentioned, mentioned);
  }
});

test("text_length は bot への mention を除いた後の長さである", async () => {
  const { byLevel } = await run({ content: `<@${BOT_ID}> やって` });

  const line = byLevel("DEBUG").find((l) => l.body === "発言を受け取った。");
  assert.equal(line?.attributes["todaimori.message.text_length"], 3);
});

test("拒否された発言では「発言を受け取った。」を出さない", async () => {
  const { byLevel } = await run({ userId: "user-2" });

  assert.equal(
    byLevel("DEBUG").some((l) => l.body === "発言を受け取った。"),
    false,
  );
});
