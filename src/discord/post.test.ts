import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { Client } from "discord.js";
import { type ChannelLookup, createPoster, discordChannels } from "./post.ts";
import { createSpeakers } from "./speakers.ts";
import { flush } from "../testing/flush.ts";

const config = {} as never;

// ChannelLookup の型を満たすための、部品付きの口の既定。
const componentStubs = {
  post: async () => "m",
  edit: async () => {},
};

function messageCreated(id: string, text: string): ServerEvent {
  return {
    type: "message.created",
    conversation: { id, config },
    message: { id: "m1", text },
  } as ServerEvent;
}

function messageCreatedWith(
  id: string,
  text: string,
  correlationId?: string,
): ServerEvent {
  return {
    ...messageCreated(id, text),
    ...(correlationId === undefined ? {} : { correlationId }),
  } as ServerEvent;
}

function failure(id: string, detail?: string): ServerEvent {
  return {
    type: "failure",
    conversation: { id, config },
    failure: {
      type: "about:blank",
      title: "boom",
      status: 500,
      detail,
    },
  } as ServerEvent;
}

function setup(
  resolve?: (channelId: string) => Promise<ChannelLookup>,
  sendImpl?: (content: string) => Promise<void>,
  speaker?: (correlationId: string | undefined) => string | undefined,
  mentionableUsers?: readonly string[],
) {
  const sent: {
    channelId: string;
    content: string;
    mentionUsers?: readonly string[];
  }[] = [];
  const resolved: string[] = [];
  const { logger, logs } = collectingLogger();
  const poster = createPoster({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    speaker,
    mentionableUsers,
    resolveChannel:
      resolve ??
      (async (channelId) => {
        resolved.push(channelId);
        return {
          kind: "ok",
          ...componentStubs,
          guildId: "g1",
          sendTyping: async () => {},
          send: async (content, sendOptions) => {
            await sendImpl?.(content);
            sent.push({
              channelId,
              content,
              mentionUsers: sendOptions?.mentionUsers,
            });
          },
        };
      }),
  });
  return { poster, sent, resolved, logs };
}

test("createPoster: 長い応答は断片に分けて先頭から順に送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent(messageCreated("discord:100", `${"a".repeat(1998)}\n\nb`));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content.length),
    [2000, 1],
  );
  assert.equal(sent[0]?.channelId, "100");
});

test("createPoster: 同じ会話の Message は順序を保って送る", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const { poster, sent } = setup(undefined, async () => {
    if (first) {
      first = false;
      await gate;
    }
  });
  poster.onEvent(messageCreated("discord:100", "one"));
  poster.onEvent(messageCreated("discord:100", "two"));
  await flush();
  assert.equal(sent.length, 0);
  release();
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["one", "two"],
  );
});

test("createPoster: 別ギルドの channel には送らず warn を出す", async () => {
  const sent: string[] = [];
  const { poster, logs } = setup(async () => ({
    kind: "ok",
    ...componentStubs,
    guildId: "other",
    sendTyping: async () => {},
    send: async (content) => {
      sent.push(content);
    },
  }));
  poster.onEvent(messageCreated("discord:100", "hi"));
  await poster.drain();
  assert.deepEqual(sent, []);
  assert.ok(logs().some((l) => l.severityText === "WARN"));
});

test("createPoster: DM (guildId が null) の channel には送らない", async () => {
  const sent: string[] = [];
  const { poster } = setup(async () => ({
    kind: "ok",
    ...componentStubs,
    guildId: null,
    sendTyping: async () => {},
    send: async (content) => {
      sent.push(content);
    },
  }));
  poster.onEvent(messageCreated("discord:100", "hi"));
  await poster.drain();
  assert.deepEqual(sent, []);
});

test("createPoster: missing と unsendable では送らず warn を出す", async () => {
  for (const kind of ["missing", "unsendable"] as const) {
    const { poster, logs } = setup(async () => ({ kind }));
    poster.onEvent(messageCreated("discord:100", "hi"));
    await poster.drain();
    assert.ok(
      logs().some((l) => l.severityText === "WARN"),
      kind,
    );
  }
});

test("createPoster: 送信が失敗したら残りの断片を捨て、次の Message は送る", async () => {
  const attempts: string[] = [];
  const { poster, logs } = setup(async (channelId) => {
    void channelId;
    return {
      kind: "ok",
      ...componentStubs,
      guildId: "g1",
      sendTyping: async () => {},
      send: async (content) => {
        attempts.push(content);
        if (attempts.length === 1) {
          throw new Error("boom");
        }
      },
    };
  });
  poster.onEvent(messageCreated("discord:100", `${"a".repeat(1999)}\n\nb`));
  poster.onEvent(messageCreated("discord:100", "next"));
  await poster.drain();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1], "next");
  const error = logs().find((l) => l.severityText === "ERROR");
  assert.equal(error?.attributes["todaimori.conversation.id"], "discord:100");
  assert.equal(error?.attributes["todaimori.discord.channel.id"], "100");
});

test("createPoster: failure は見出しに detail を足して送り、ログにも残す", async () => {
  const { poster, sent, logs } = setup();
  poster.onEvent(failure("discord:100", "secret detail"));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。\n原因:\n```\nsecret detail\n```"],
  );
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "ERROR" &&
        l.attributes["todaimori.failure.detail"] === "secret detail",
    ),
  );
});

test("createPoster: 対象外の会話の failure は resolveChannel も ERROR も出さない", async () => {
  const { poster, resolved, sent, logs } = setup();
  poster.onEvent(failure("slack:100", "x"));
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.deepEqual(sent, []);
  assert.equal(
    logs().some((l) => l.severityText === "ERROR"),
    false,
  );
});

test("createPoster: failure に detail が無ければ見出しだけを送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent(failure("discord:100"));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。"],
  );
});

test("createPoster: failure の detail が null でも、見出しだけを送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent(failure("discord:100", null as unknown as string));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。"],
  );
});

test("createPoster: failure の detail が object なら、ログには JSON の文字列を載せ、見出しだけを送る", async () => {
  const { poster, sent, logs } = setup();
  poster.onEvent(
    failure("discord:100", { code: "x", msg: "y" } as unknown as string),
  );
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。"],
  );
  const error = logs().find(
    (l) =>
      l.severityText === "ERROR" &&
      l.body === "server が応答の生成の失敗を伝えた。",
  );
  assert.equal(
    error?.attributes["todaimori.failure.detail"],
    '{"code":"x","msg":"y"}',
  );
});

test("createPoster: failure の status が文字列なら、ログに載せず、ほかの属性は載せる", async () => {
  const { poster, logs } = setup();
  poster.onEvent({
    type: "failure",
    conversation: { id: "discord:100" },
    failure: { type: "about:blank", title: "boom", status: "500", detail: "x" },
  } as unknown as ServerEvent);
  await poster.drain();
  const error = logs().find(
    (l) =>
      l.severityText === "ERROR" &&
      l.body === "server が応答の生成の失敗を伝えた。",
  );
  assert.ok(error);
  assert.equal("todaimori.failure.status" in error.attributes, false);
  assert.equal(error.attributes["todaimori.failure.title"], "boom");
  assert.equal(error.attributes["todaimori.failure.detail"], "x");
});

test("createPoster: failure が無いイベントでも、見出しだけを送り、ERROR を残す", async () => {
  const { poster, sent, logs } = setup();
  poster.onEvent({
    type: "failure",
    conversation: { id: "discord:100" },
  } as unknown as ServerEvent);
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。"],
  );
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "ERROR" &&
        l.body === "server が応答の生成の失敗を伝えた。",
    ),
  );
  assert.equal(
    logs().some((l) => l.body === "イベントの処理に失敗した。"),
    false,
  );
});

test("createPoster: failure が null のイベントでも、見出しだけを送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent({
    type: "failure",
    conversation: { id: "discord:100" },
    failure: null,
  } as unknown as ServerEvent);
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => s.content),
    ["応答の生成に失敗した。"],
  );
});

test("createPoster: conversation が無い failure は送らず、detail を ERROR に残す", async () => {
  const { poster, resolved, sent, logs } = setup();
  poster.onEvent({
    type: "failure",
    failure: { detail: "x" },
  } as unknown as ServerEvent);
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.deepEqual(sent, []);
  const error = logs().find(
    (l) => l.body === "server が応答の生成の失敗を伝えた。",
  );
  assert.equal(error?.severityText, "ERROR");
  assert.equal(error?.attributes["todaimori.failure.detail"], "x");
  assert.equal("todaimori.conversation.id" in (error?.attributes ?? {}), false);
  assert.equal(
    logs().some((l) => l.body === "イベントの処理に失敗した。"),
    false,
  );
});

test("createPoster: conversation.id が数値の failure は送らず、detail を ERROR に残す", async () => {
  const { poster, resolved, sent, logs } = setup();
  poster.onEvent({
    type: "failure",
    conversation: { id: 100 },
    failure: { detail: "x" },
  } as unknown as ServerEvent);
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.deepEqual(sent, []);
  const error = logs().find(
    (l) => l.body === "server が応答の生成の失敗を伝えた。",
  );
  assert.equal(error?.severityText, "ERROR");
  assert.equal(error?.attributes["todaimori.failure.detail"], "x");
  assert.equal("todaimori.conversation.id" in (error?.attributes ?? {}), false);
  assert.equal(
    logs().some((l) => l.body === "イベントの処理に失敗した。"),
    false,
  );
});

test("createPoster: scheduler の failure は送らず detail をログに残す", async () => {
  const { poster, resolved, logs } = setup();
  poster.onEvent(
    failure("discord:sched:123e4567-e89b-12d3-a456-426614174000::daily", "why"),
  );
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "ERROR" &&
        l.attributes["todaimori.failure.detail"] === "why",
    ),
  );
});

test("createPoster: foreign と scheduler の応答では resolveChannel を呼ばない", async () => {
  const { poster, resolved } = setup();
  poster.onEvent(messageCreated("slack:100", "hi"));
  poster.onEvent(
    messageCreated(
      "discord:sched:123e4567-e89b-12d3-a456-426614174000::daily",
      "hi",
    ),
  );
  poster.onEvent(messageCreated("discord:abc", "hi"));
  await poster.drain();
  assert.deepEqual(resolved, []);
});

test("createPoster: 空白だけの text は送らない", async () => {
  const { poster, resolved } = setup();
  poster.onEvent(messageCreated("discord:100", " \n\n "));
  await poster.drain();
  assert.deepEqual(resolved, []);
});

test("createPoster: 対象外の種類のイベントは何もしない", async () => {
  const { poster, resolved, logs } = setup();
  poster.onEvent({ type: "other" } as unknown as ServerEvent);
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.deepEqual(logs(), []);
});

test("createPoster: 応答の本文は DEBUG 以外のログに出ない", async () => {
  const text = "ひみつの本文";
  const { poster, logs } = setup(async () => {
    throw new Error("boom");
  });
  poster.onEvent(messageCreated("discord:100", text));
  poster.onEvent(messageCreated("slack:1", text));
  poster.onEvent(messageCreated("discord:abc", text));
  await poster.drain();
  for (const log of logs()) {
    if (log.severityText !== "DEBUG") {
      assert.equal(JSON.stringify(log).includes(text), false);
    }
  }
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "DEBUG" &&
        l.attributes["todaimori.message.text"] === text,
    ),
  );
});

test("createPoster: drain は上限を過ぎたら warn を出して解決する", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { logger, logs } = collectingLogger();
  const poster = createPoster({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    drainMs: 500,
    resolveChannel: () => new Promise<ChannelLookup>(() => {}),
  });
  poster.onEvent(messageCreated("discord:100", "hi"));
  const draining = poster.drain();
  await Promise.resolve();
  t.mock.timers.tick(500);
  await draining;
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "WARN" &&
        l.attributes["todaimori.discord.post.pending_count"] === 1,
    ),
  );
});

test("createPoster: drain の上限を過ぎたら、送信中の応答の残りの断片を送らない", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { logger, logs } = collectingLogger();
  const sent: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const poster = createPoster({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    drainMs: 500,
    resolveChannel: async () => ({
      kind: "ok",
      ...componentStubs,
      guildId: "g1",
      sendTyping: async () => {},
      send: async (content) => {
        if (sent.length === 0) {
          sent.push(content);
          await gate;
          return;
        }
        sent.push(content);
      },
    }),
  });
  poster.onEvent(
    messageCreated("discord:100", `${"a".repeat(1998)}\n\nb\n\nc`),
  );
  await flush();
  const draining = poster.drain();
  await Promise.resolve();
  t.mock.timers.tick(500);
  await draining;
  release();
  await flush();
  assert.equal(sent.length, 1);
  const skipped = logs().find(
    (l) =>
      l.severityText === "WARN" &&
      typeof l.attributes["todaimori.discord.post.skipped_count"] === "number",
  );
  assert.equal(skipped?.attributes["todaimori.conversation.id"], "discord:100");
  assert.equal(skipped?.attributes["todaimori.discord.channel.id"], "100");
  assert.ok(
    (skipped?.attributes["todaimori.discord.post.skipped_count"] as number) >=
      1,
  );
});

test("createPoster: invalid の failure は detail を error に残し、投稿しない", async () => {
  const { poster, resolved, logs } = setup();
  poster.onEvent(failure("discord:abc", "why"));
  await poster.drain();
  assert.deepEqual(resolved, []);
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "ERROR" &&
        l.attributes["todaimori.failure.detail"] === "why",
    ),
  );
});

function runSetup(overrides?: Partial<Extract<ChannelLookup, { kind: "ok" }>>) {
  const { logger, logs } = collectingLogger();
  const poster = createPoster({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    resolveChannel: async () => ({
      kind: "ok",
      guildId: "g1",
      send: async () => {},
      sendTyping: async () => {},
      ...componentStubs,
      ...overrides,
    }),
  });
  return { poster, logs };
}

test("createPoster.run: 同じ会話の task は積んだ順に走り、true を返す", async () => {
  const { poster } = runSetup();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = poster.run("discord:100", "100", async () => {
    await gate;
    order.push("first");
  });
  const second = poster.run("discord:100", "100", async () => {
    order.push("second");
  });
  await flush();
  assert.deepEqual(order, []);
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(order, ["first", "second"]);
});

test("createPoster.run: channel を使えなければ task を呼ばず false を返す", async () => {
  const { poster, logs } = runSetup({ guildId: "other" });
  let called = false;
  const ok = await poster.run("discord:100", "100", async () => {
    called = true;
  });
  assert.equal(ok, false);
  assert.equal(called, false);
  assert.ok(logs().some((l) => l.severityText === "WARN"));
});

test("createPoster.run: channel が見つからない・送れないなら task を呼ばず false を返す", async () => {
  for (const kind of ["missing", "unsendable"] as const) {
    const { poster } = setup(async () => ({ kind }));
    let called = false;
    const ok = await poster.run("discord:100", "100", async () => {
      called = true;
    });
    assert.equal(ok, false, kind);
    assert.equal(called, false, kind);
  }
});

test("createPoster.run: task が投げたら error を残して false を返す", async () => {
  const { poster, logs } = runSetup();
  const ok = await poster.run("discord:100", "100", async () => {
    throw new Error("boom");
  });
  assert.equal(ok, false);
  assert.ok(logs().some((l) => l.severityText === "ERROR"));
});

test("createPoster.run: drain の後は積めず false を返す", async () => {
  const { poster, logs } = runSetup();
  await poster.drain();
  const ok = await poster.run("discord:100", "100", async () => {});
  assert.equal(ok, false);
  assert.ok(logs().some((l) => l.severityText === "WARN"));
});

test("discordChannels: fetch が null なら missing、送れなければ unsendable、送れれば ok を返す", async () => {
  const lookup = (channel: unknown) =>
    discordChannels({
      channels: { fetch: async () => channel },
    } as unknown as Client)("1");

  assert.deepEqual(await lookup(null), { kind: "missing" });
  assert.deepEqual(await lookup({ isSendable: () => false }), {
    kind: "unsendable",
  });
  const ok = await lookup({
    isSendable: () => true,
    isDMBased: () => false,
    guildId: "g9",
  });
  assert.equal(ok.kind, "ok");
  assert.equal(ok.kind === "ok" ? ok.guildId : undefined, "g9");
});

test("createPoster.run: failureMessage を渡すと、task の失敗をその文言で error に残す", async () => {
  const { poster, logs } = runSetup();
  const ok = await poster.run(
    "discord:100",
    "100",
    async () => {
      throw new Error("boom");
    },
    "失敗の通知の投稿に失敗した。",
  );
  assert.equal(ok, false);
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "ERROR" && l.body === "失敗の通知の投稿に失敗した。",
    ),
  );
});

test("createPoster: 発話者がいれば先頭の断片だけに mention を付ける", async () => {
  const { poster, sent } = setup(undefined, undefined, () => "u1");
  poster.onEvent(messageCreated("discord:100", `${"a".repeat(2500)}`));
  await poster.drain();
  assert.equal(sent.length, 2);
  assert.ok(sent[0]?.content.startsWith("<@u1>\na"));
  assert.deepEqual(sent[0]?.mentionUsers, ["u1"]);
  assert.ok(sent.every((s) => s.content.length <= 2000));
  assert.equal(sent[1]?.content.startsWith("<@"), false);
  assert.equal(sent[1]?.mentionUsers, undefined);
});

test("createPoster: mention は先頭の行に単独で置き、本文の Markdown を崩さない", async () => {
  const { poster, sent } = setup(undefined, undefined, () => "u1");
  poster.onEvent(messageCreated("discord:100", "# 見出し"));
  await poster.drain();
  assert.equal(sent[0]?.content, "<@u1>\n# 見出し");
});

test("createPoster: mention を付けても先頭の断片は 2000 文字に収まる", async () => {
  const { poster, sent } = setup(undefined, undefined, () => "12345678901234");
  poster.onEvent(messageCreated("discord:100", "a".repeat(2000)));
  await poster.drain();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((s) => s.content.length <= 2000));
  assert.equal(sent[0]?.content.length, 2000);
});

test("createPoster: 発話者がいなければ従来どおり mention を付けない", async () => {
  const { poster, sent } = setup(undefined, undefined, () => undefined);
  poster.onEvent(messageCreated("discord:100", "hello"));
  await poster.drain();
  assert.deepEqual(sent, [
    { channelId: "100", content: "hello", mentionUsers: undefined },
  ]);
});

test("createPoster: 発話者は受け取った時点で引く", async () => {
  let current: string | undefined = "u1";
  const { poster, sent } = setup(undefined, undefined, () => current);
  poster.onEvent(messageCreated("discord:100", "hello"));
  current = undefined;
  await poster.drain();
  assert.equal(sent[0]?.content, "<@u1>\nhello");
});

test("createPoster: event.correlationId で発話者を引く", async () => {
  const table = new Map([["c1", "u1"]]);
  const { poster, sent } = setup(undefined, undefined, (correlationId) =>
    correlationId === undefined ? undefined : table.get(correlationId),
  );
  poster.onEvent(messageCreatedWith("discord:100", "a", "c1"));
  poster.onEvent(messageCreatedWith("discord:100", "b", "c2"));
  poster.onEvent(messageCreatedWith("discord:100", "c"));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => [s.content, s.mentionUsers]),
    [
      ["<@u1>\na", ["u1"]],
      ["b", undefined],
      ["c", undefined],
    ],
  );
});

test("createPoster: failure の通知には mention を付けない", async () => {
  const { poster, sent } = setup(undefined, undefined, () => "u1");
  poster.onEvent(failure("discord:100", "壊れた"));
  await poster.drain();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.content.includes("<@u1>"), false);
  assert.equal(sent[0]?.mentionUsers, undefined);
});

test("discordChannels: send は mentionUsers があるときだけ users を許可する", async () => {
  const calls: unknown[] = [];
  const channel = {
    isSendable: () => true,
    isDMBased: () => false,
    guildId: "g9",
    send: async (payload: unknown) => {
      calls.push(payload);
      return { id: "x" };
    },
  };
  const ok = await discordChannels({
    channels: { fetch: async () => channel },
  } as unknown as Client)("1");
  assert.equal(ok.kind, "ok");
  if (ok.kind !== "ok") {
    return;
  }
  await ok.send("plain");
  await ok.send("<@u1>\nhi", { mentionUsers: ["u1"] });
  await ok.send("<@u1> <@u2>", { mentionUsers: ["u1", "u2"] });
  await ok.send("empty", { mentionUsers: [] });
  assert.deepEqual(calls, [
    { content: "plain", allowedMentions: { parse: [] } },
    { content: "<@u1>\nhi", allowedMentions: { parse: [], users: ["u1"] } },
    {
      content: "<@u1> <@u2>",
      allowedMentions: { parse: [], users: ["u1", "u2"] },
    },
    { content: "empty", allowedMentions: { parse: [] } },
  ]);
});

test("createPoster: 発話者がいない応答は、本文中の許可ユーザの mention を通知の対象にする", async () => {
  const { poster, sent } = setup(undefined, undefined, undefined, ["200"]);
  poster.onEvent(messageCreated("discord:100", "<@200> 時間だ <@!200>"));
  await poster.drain();
  assert.deepEqual(sent, [
    {
      channelId: "100",
      content: "<@200> 時間だ <@!200>",
      mentionUsers: ["200"],
    },
  ]);
});

test("createPoster: 許可ユーザでない ID と、許可ユーザの指定が無いときは通知の対象にしない", async () => {
  const other = setup(undefined, undefined, undefined, ["200"]);
  other.poster.onEvent(messageCreated("discord:100", "<@300> hi"));
  await other.poster.drain();
  assert.equal(other.sent[0]?.mentionUsers, undefined);
  const none = setup();
  none.poster.onEvent(messageCreated("discord:100", "<@200> hi"));
  await none.poster.drain();
  assert.equal(none.sent[0]?.mentionUsers, undefined);
});

test("createPoster: 発話者がいる応答は、本文に許可ユーザの mention があっても発話者だけを通知する", async () => {
  const { poster, sent } = setup(undefined, undefined, () => "u1", ["200"]);
  poster.onEvent(messageCreated("discord:100", "<@200> hi"));
  await poster.drain();
  assert.deepEqual(sent[0]?.mentionUsers, ["u1"]);
});

test("createPoster: failure には本文に許可ユーザの mention があっても通知を付けない", async () => {
  const { poster, sent } = setup(undefined, undefined, undefined, ["200"]);
  poster.onEvent(failure("discord:100", "<@200> 壊れた"));
  await poster.drain();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.content.includes("<@200>"), true);
  assert.equal(sent[0]?.mentionUsers, undefined);
});

test("createPoster: 同じ correlationId の 2 件目の message.created には mention を付けない", async () => {
  const speakers = createSpeakers();
  const c1 = speakers.register("discord:100", "u1");
  const c2 = speakers.register("discord:100", "u2");
  const { poster, sent } = setup(undefined, undefined, (id) =>
    speakers.take(id),
  );
  poster.onEvent(messageCreatedWith("discord:100", "a", c1));
  poster.onEvent(messageCreatedWith("discord:100", "b", c1));
  poster.onEvent(messageCreatedWith("discord:100", "c", c2));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => [s.content, s.mentionUsers]),
    [
      ["<@u1>\na", ["u1"]],
      ["b", undefined],
      ["<@u2>\nc", ["u2"]],
    ],
  );
});

test("createPoster: 空白だけの message.created は mention を消費せず、次の応答に付く", async () => {
  const speakers = createSpeakers();
  const c1 = speakers.register("discord:100", "u1");
  const { poster, sent } = setup(undefined, undefined, (id) =>
    speakers.take(id),
  );
  poster.onEvent(messageCreatedWith("discord:100", "  \n ", c1));
  poster.onEvent(messageCreatedWith("discord:100", "real", c1));
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => [s.content, s.mentionUsers]),
    [["<@u1>\nreal", ["u1"]]],
  );
});

// #110: once の定義は md が消えた後でも、ID に入った channel だけで投稿先が決まる。
test("createPoster: ID に channel を持つ定期実行の応答はその channel へ送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent(
    messageCreated(
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
      "hi",
    ),
  );
  poster.onEvent(
    messageCreated(
      "discord:sched:123e4567-e89b-12d3-a456-426614174000::other",
      "hi",
    ),
  );
  await poster.drain();
  assert.deepEqual(
    sent.map((s) => [s.channelId, s.content]),
    [["555", "hi"]],
  );
});

test("createPoster: ID に channel を持つ定期実行の失敗はその channel へ送る", async () => {
  const { poster, sent } = setup();
  poster.onEvent(
    failure(
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
      "why",
    ),
  );
  await poster.drain();
  assert.equal(sent[0]?.channelId, "555");
});
