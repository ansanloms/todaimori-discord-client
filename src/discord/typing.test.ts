import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { ChannelLookup } from "./post.ts";
import { createTyping } from "./typing.ts";

// ChannelLookup の ok が要る部品付きの投稿の偽物。typing は使わない。
const componentStubs = {
  post: async () => "m",
  edit: async () => {},
};

async function flush() {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const config = {} as never;

// approval・question は会話 ID だけを使うので、残りのフィールドは省く。
const running = (id: string) =>
  ({
    type: "conversation.running",
    conversation: { id, config },
  }) as ServerEvent;
const idle = (id: string) =>
  ({ type: "conversation.idle", conversation: { id, config } }) as ServerEvent;
const approval = (id: string) =>
  ({
    type: "approval.requested",
    approval: { id: "a1", conversation: { id, config } },
  }) as unknown as ServerEvent;
const question = (id: string) =>
  ({
    type: "question.requested",
    question: { id: "q1", conversation: { id, config } },
  }) as unknown as ServerEvent;

const INTERVAL = 100;
const MAX = 1_000;

function setup(
  t: TestContext,
  resolve?: (channelId: string) => Promise<ChannelLookup>,
  sendTyping?: (channelId: string) => Promise<void>,
  schedulerChannel?: (name: string) => string | undefined,
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: string[] = [];
  const resolved: string[] = [];
  const { logger, logs } = collectingLogger();
  const typing = createTyping({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    intervalMs: INTERVAL,
    maxMs: MAX,
    schedulerChannel,
    resolveChannel:
      resolve ??
      (async (channelId) => {
        resolved.push(channelId);
        return {
          kind: "ok",
          guildId: "g1",
          send: async () => {},
          ...componentStubs,
          sendTyping: async () => {
            await sendTyping?.(channelId);
            sent.push(channelId);
          },
        };
      }),
  });
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  return { typing, sent, resolved, logs, tick };
}

test("createTyping: running ですぐ 1 回送り、intervalMs ごとに送り直す", async (t) => {
  const { typing, sent, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  await flush();
  assert.deepEqual(sent, ["100"]);
  await tick(INTERVAL);
  assert.equal(sent.length, 2);
  await tick(INTERVAL);
  assert.equal(sent.length, 3);
  typing.stopAll();
});

test("createTyping: idle で止まる", async (t) => {
  const { typing, sent, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(idle("discord:100"));
  await tick(INTERVAL * 5);
  assert.equal(sent.length, 1);
});

test("createTyping: approval.requested で止まり、次の running で再開する", async (t) => {
  const { typing, sent, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(approval("discord:100"));
  await tick(INTERVAL * 5);
  assert.equal(sent.length, 1);
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 2);
  await tick(INTERVAL);
  assert.equal(sent.length, 3);
  typing.stopAll();
});

test("createTyping: question.requested で止まり、次の running で再開する", async (t) => {
  const { typing, sent, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(question("discord:100"));
  await tick(INTERVAL * 5);
  assert.equal(sent.length, 1);
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 2);
  typing.stopAll();
});

test("createTyping: stopAll で全会話が止まり、その後の running でまた始まる", async (t) => {
  const { typing, sent, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  typing.onEvent(running("discord:200"));
  await flush();
  assert.deepEqual(sent, ["100", "200"]);
  typing.stopAll();
  await tick(INTERVAL * 5);
  assert.equal(sent.length, 2);
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 3);
  typing.stopAll();
});

test("createTyping: 送信が失敗したら止まり、warn が出る。同じ実行では送り直さず、idle の後の running で始まる", async (t) => {
  let fail = true;
  const { typing, sent, logs, tick } = setup(t, undefined, async () => {
    if (fail) {
      throw new Error("boom");
    }
  });
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 1);
  await tick(INTERVAL * 3);
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 0);
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 1);

  fail = false;
  typing.onEvent(idle("discord:100"));
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 1);
  typing.stopAll();
});

for (const [name, waiting] of [
  ["approval.requested", approval],
  ["question.requested", question],
] as const) {
  test(`createTyping: 休止の Entry は ${name} で消えず、同じ実行では送り直さない`, async (t) => {
    const { typing, sent, logs, tick } = setup(t, undefined, async () => {
      throw new Error("boom");
    });
    const warns = () => logs().filter((l) => l.severityText === "WARN").length;
    typing.onEvent(running("discord:100"));
    await flush();
    assert.equal(warns(), 1);
    typing.onEvent(waiting("discord:100"));
    typing.onEvent(running("discord:100"));
    await flush();
    await tick(INTERVAL * 3);
    assert.equal(sent.length, 0);
    assert.equal(warns(), 1);
    typing.stopAll();
  });
}

test("createTyping: 上限で止まり、info が出る", async (t) => {
  const { typing, sent, logs, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  await flush();
  await tick(MAX);
  const count = sent.length;
  assert.ok(logs().some((l) => l.severityText === "INFO"));
  await tick(INTERVAL * 5);
  assert.equal(sent.length, count);
  typing.stopAll();
});

test("createTyping: 動作中の会話に running が重ねて届いても送信が増えない", async (t) => {
  const { typing, sent, resolved, tick } = setup(t);
  typing.onEvent(running("discord:100"));
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(resolved.length, 1);
  await tick(INTERVAL);
  assert.equal(sent.length, 2);
  typing.stopAll();
});

test("createTyping: resolveChannel を待つ間に idle が届いたら、1 回も送らない", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent: string[] = [];
  const { typing, tick } = setup(t, async () => {
    await gate;
    return {
      kind: "ok",
      guildId: "g1",
      send: async () => {},
      ...componentStubs,
      sendTyping: async () => {
        sent.push("x");
      },
    };
  });
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(idle("discord:100"));
  release();
  await flush();
  await tick(INTERVAL * 5);
  assert.equal(sent.length, 0);
});

test("createTyping: resolveChannel を待つ間に idle と running が続けて届いても、系列は 1 本だけになる", async (t) => {
  const releases: (() => void)[] = [];
  const sent: string[] = [];
  const { typing, tick } = setup(t, async () => {
    await new Promise<void>((resolve) => releases.push(resolve));
    return {
      kind: "ok",
      guildId: "g1",
      send: async () => {},
      ...componentStubs,
      sendTyping: async () => {
        sent.push("x");
      },
    };
  });
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(idle("discord:100"));
  typing.onEvent(running("discord:100"));
  await flush();
  assert.equal(releases.length, 2);
  for (const release of releases) {
    release();
  }
  await flush();
  assert.equal(sent.length, 1);
  await tick(INTERVAL);
  assert.equal(sent.length, 2);
  await tick(INTERVAL);
  assert.equal(sent.length, 3);
  typing.stopAll();
});

test("createTyping: foreign・scheduler・invalid の会話では resolveChannel を呼ばない", async (t) => {
  const { typing, resolved } = setup(t);
  typing.onEvent(running("other:100"));
  typing.onEvent(
    running("discord:sched:123e4567-e89b-12d3-a456-426614174000:daily"),
  );
  typing.onEvent(running("discord:abc"));
  await flush();
  assert.deepEqual(resolved, []);
});

test("createTyping: missing・unsendable・別ギルド・DM では送らない", async (t) => {
  const sent: string[] = [];
  const lookups: Record<string, ChannelLookup> = {
    "1": { kind: "missing" },
    "2": { kind: "unsendable" },
    "3": {
      kind: "ok",
      guildId: "other",
      send: async () => {},
      ...componentStubs,
      sendTyping: async () => {
        sent.push("3");
      },
    },
    "4": {
      kind: "ok",
      guildId: null,
      send: async () => {},
      ...componentStubs,
      sendTyping: async () => {
        sent.push("4");
      },
    },
  };
  const { typing, logs, tick } = setup(
    t,
    async (channelId) => lookups[channelId]!,
  );
  for (const id of ["1", "2", "3", "4"]) {
    typing.onEvent(running(`discord:${id}`));
  }
  await flush();
  await tick(INTERVAL * 5);
  assert.deepEqual(sent, []);
  // 出せない理由を debug に残す。guild は channel を引けたときだけ載せる。
  const skipped = logs().filter(
    (l) => l.body === "入力中の表示を出せない channel なので出さない。",
  );
  const guildOf = (channelId: string) =>
    skipped.find(
      (l) => l.attributes["todaimori.discord.channel.id"] === channelId,
    )?.attributes["todaimori.discord.guild.id"];
  assert.equal(skipped.length, 4);
  assert.equal(guildOf("1"), undefined);
  assert.equal(guildOf("2"), undefined);
  assert.equal(guildOf("3"), "other");
});

test("createTyping: sendTyping を待つ間に idle が届き、その送信が失敗しても warn は出ない", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  const { typing, logs, tick } = setup(t, undefined, async () => {
    attempts++;
    await gate;
    throw new Error("boom");
  });
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(idle("discord:100"));
  release();
  await flush();
  await tick(INTERVAL * 5);
  assert.equal(attempts, 1);
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 0);
});

test("createTyping: resolveChannel を待つ間に idle が届き、その引きが失敗しても warn は出ない", async (t) => {
  let fail!: () => void;
  const gate = new Promise<void>((_, reject) => {
    fail = () => reject(new Error("down"));
  });
  let lookups = 0;
  const { typing, logs, tick } = setup(t, async () => {
    lookups++;
    await gate;
    throw new Error("unreachable");
  });
  typing.onEvent(running("discord:100"));
  await flush();
  typing.onEvent(idle("discord:100"));
  fail();
  await flush();
  await tick(INTERVAL * 5);
  assert.equal(lookups, 1);
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 0);
});

test("createTyping: 何もしていないときの idle と stopAll はログを出さない", async (t) => {
  const { typing, logs } = setup(t);
  typing.onEvent(idle("discord:100"));
  typing.stopAll();
  assert.deepEqual(logs(), []);
});

test("createTyping: schedulerChannel が channel を返す定期実行の会話ではその channel に表示する", async (t) => {
  const { typing, sent } = setup(t, undefined, undefined, (name) =>
    name === "daily" ? "555" : undefined,
  );
  typing.onEvent(
    running("discord:sched:123e4567-e89b-12d3-a456-426614174000:daily"),
  );
  typing.onEvent(
    running("discord:sched:123e4567-e89b-12d3-a456-426614174000:other"),
  );
  await flush();
  assert.deepEqual(sent, ["555"]);
  typing.stopAll();
});
