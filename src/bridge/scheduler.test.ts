import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { createSchedulerBridge } from "./scheduler.ts";
import { createSender } from "./send.ts";
import type { Notice } from "../discord/notice.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import { createApi } from "../server/api.ts";
import type { CommandOptions, CommandResult } from "./command.ts";
import type { SchedulerDefinition, Settings } from "../settings/load.ts";
import { collectingLogger } from "../testing/logs.ts";

// キーごとに処理を繋ぐ直列キュー。task が失敗しても次を止めない。
// 本物 (src/discord/queue.ts の createSerialQueue) は使えない。src/bridge/ は src/discord/ を値で import できず、テストにも同じ規則が掛かる。
const createTestQueue = (): Pick<SerialQueue, "push"> => {
  const tails = new Map<string, Promise<void>>();
  return {
    push(key, task) {
      const tail = (tails.get(key) ?? Promise.resolve()).then(async () => {
        try {
          await task();
        } catch {
          // 次の task を止めない。
        }
      });
      tails.set(key, tail);
      return true;
    },
  };
};

type Call = { method: string; path: string; body: unknown };
type Method = "PUT" | "POST" | "DELETE";

const conversations: Settings["conversations"] = {
  general: {
    path: "/general.md",
    model: "conv-model",
    effort: "conv-effort",
    trigger: "all",
    body: "会話の指示",
  },
  channels: new Map(),
  threads: new Map([
    [
      "chan-parent",
      {
        path: "/t.md",
        model: "thread-model",
        trigger: "mention" as const,
        body: "",
      },
    ],
  ]),
};

const definition = (
  values: Partial<SchedulerDefinition> & { name: string },
): SchedulerDefinition => ({
  path: `/schedulers/${values.name}.md`,
  schedule: "0 9 * * *",
  once: false,
  mode: "ephemeral",
  body: "入力",
  ...values,
});

const schedulers = (
  definitions: SchedulerDefinition[],
  general: Settings["schedulers"]["general"] = {
    path: "/schedulers/general.md",
    model: "sched-model",
    effort: "sched-effort",
    body: "定期実行の指示",
  },
): Settings["schedulers"] => ({
  general,
  definitions: new Map(definitions.map((d) => [d.name, d])),
});

const triggered = (
  id: string,
  trigger: "manual" | "schedule" = "schedule",
  input = "朝の入力",
  once = false,
) =>
  ({
    type: "scheduler.triggered",
    scheduler: { id, input, schedule: "0 9 * * *", once },
    trigger,
  }) as unknown as ServerEvent;

const idle = (id: string) =>
  ({
    type: "conversation.idle",
    conversation: { id, config: { model: "m", effort: "e" } },
  }) as unknown as ServerEvent;

// 発火ごとの runId。setup の newRunId が 1 から順に返す。
const runId = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RUN1 = runId(1);
const RUN2 = runId(2);

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

type Reply = () => Response;

function setup(
  options: {
    defs?: SchedulerDefinition[];
    replies?: Partial<Record<Method, Reply[]>>;
    // この method の要求は、release を呼ぶまで応答を止める。
    hold?: Method[];
    lookup?: (channelId: string) => Promise<PlaceLookup>;
    removeFile?: (path: string) => Promise<void>;
    general?: Settings["schedulers"]["general"];
    conversations?: () => Settings["conversations"];
    templateVars?: TemplateVars;
    runCommand?: (options: CommandOptions) => Promise<CommandResult>;
  } = {},
) {
  const calls: Call[] = [];
  const posted: {
    id: string;
    output: { text: string; truncated: boolean };
  }[] = [];
  const removed: string[] = [];
  const notices: { id: string; notice: Notice }[] = [];
  const { logger, logs, lines } = collectingLogger("DEBUG");
  // 応答を止めている要求。release が先頭から解く。
  const gates: Record<Method, Array<() => void>> = {
    PUT: [],
    POST: [],
    DELETE: [],
  };
  const arrivals: Record<Method, Array<() => void>> = {
    PUT: [],
    POST: [],
    DELETE: [],
  };
  let inflight = 0;
  let runs = 0;

  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    inflight += 1;
    try {
      const request = new Request(input, init);
      const method = request.method as Method;
      const text = await request.text();
      calls.push({
        method,
        path: new URL(request.url).pathname,
        body: text === "" ? undefined : JSON.parse(text),
      });
      if (options.hold?.includes(method)) {
        await new Promise<void>((resolve) => {
          gates[method].push(resolve);
          for (const notify of arrivals[method].splice(0)) {
            notify();
          }
        });
      }
      const reply = options.replies?.[method]?.shift();
      if (reply) {
        return reply();
      }
      return new Response(null, {
        status: method === "PUT" ? 201 : method === "POST" ? 202 : 204,
      });
    } finally {
      inflight -= 1;
    }
  }) as typeof fetch;
  const api = createApi("http://server.test", { fetch: fetchFn });
  const sender = createSender({ api, logger });
  const bridge = createSchedulerBridge({
    api,
    idPrefix: "d",
    guildId: "guild-1",
    schedulers: () =>
      options.general === undefined
        ? schedulers(options.defs ?? [])
        : schedulers(options.defs ?? [], options.general),
    conversations: options.conversations ?? (() => conversations),
    newRunId: () => runId(++runs),
    sender,
    notify: (id, notice) => {
      notices.push({ id, notice });
    },
    queue: createTestQueue(),
    isSchedulerConversation: (id) => id.startsWith("d:sched:"),
    lookupPlace:
      options.lookup ??
      (async () => ({
        kind: "ok",
        guildId: "guild-1",
        place: { kind: "channel", channelId: "chan-1" },
      })),
    removeFile:
      options.removeFile ??
      (async (path) => {
        removed.push(path);
      }),
    logger,
    templateVars: options.templateVars ?? {
      forPlace: async () => ({}),
      forGuild: async () => ({}),
    },
    commandCwd: "/config",
    ...(options.runCommand === undefined
      ? {}
      : { runCommand: options.runCommand }),
    postText: (id, output) => {
      posted.push({ id, output });
    },
  });
  // 止めた要求が来るまで待つ。
  const arrived = async (method: Method): Promise<void> => {
    if (gates[method].length > 0) {
      return;
    }
    await new Promise<void>((resolve) => arrivals[method].push(resolve));
  };
  // 止めた要求のうち、いちばん古いものを解く。
  const release = (method: Method): void => {
    gates[method].shift()?.();
  };
  // 飛んでいる要求が無くなり、処理が落ち着くまで待つ。
  const settled = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3;) {
      await new Promise((resolve) => setImmediate(resolve));
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };
  return {
    calls,
    bridge,
    logs,
    lines,
    removed,
    notices,
    posted,
    arrived,
    release,
    settled,
  };
}

const status =
  (code: number): Reply =>
  () =>
    new Response(null, { status: code });

const summary = (calls: Call[]) =>
  calls.map((call) => `${call.method} ${call.path}`);

test("ほかの接頭辞の発火は無視する", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("x:a"));
  await wait();

  assert.equal(calls.length, 0);
});

test("定義に無い名前は無視して warn を出す", async () => {
  const { calls, bridge, logs } = setup();

  bridge.onEvent(triggered("d:missing"));
  await wait();

  assert.equal(calls.length, 0);
  assert.ok(logs().some((log) => log.severityText === "WARN"));
  assert.equal(
    logs().some((log) => log.severityText === "ERROR"),
    false,
  );
});

test("一時的な会話は PUT、POST の順で送り、DELETE しない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "morning", model: "own-model" })],
  });

  bridge.onEvent(triggered("d:morning"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:morning`,
    `POST /conversations/d:sched:${RUN1}:morning/inputs`,
  ]);
  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "own-model",
      effort: "sched-effort",
      systemPrompt: "定期実行の指示",
    },
  });
  assert.deepEqual(calls[1]?.body, { text: "朝の入力" });
});

test("一時的な会話の systemPrompt は guild の変数だけで置き換える", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "morning" })],
    general: {
      path: "/schedulers/general.md",
      model: "sched-model",
      effort: "sched-effort",
      body: "guild は {{discord.guild.id}}、channel は {{discord.channel.id}}。",
    },
    templateVars: {
      forGuild: async () => ({ "discord.guild.id": "guild-1" }),
      forPlace: async () => {
        throw new Error("一時的な会話で forPlace は呼ばない。");
      },
    },
  });

  bridge.onEvent(triggered("d:morning"));
  await wait();

  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "sched-model",
      effort: "sched-effort",
      systemPrompt: "guild は guild-1、channel は {{discord.channel.id}}。",
    },
  });
});

test("model と effort を決められなければ、PUT も POST もせず、その ID を DELETE して error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    general: null,
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [`DELETE /conversations/d:sched:${RUN1}:a`]);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));
});

test("trigger が manual でも同じ流れで送る", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a", "manual"));
  await wait();

  assert.equal(calls.length, 2);
});

test("実行中に同じ名前の発火が来ても飛ばさず、別の ID で始める", async () => {
  const { calls, bridge, logs } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:a`,
    `POST /conversations/d:sched:${RUN1}:a/inputs`,
    `PUT /conversations/d:sched:${RUN2}:a`,
    `POST /conversations/d:sched:${RUN2}:a/inputs`,
  ]);
  assert.equal(
    logs().some((log) => log.severityText === "WARN"),
    false,
  );
});

test("conversation.idle でその ID を DELETE し、ほかの実行の会話は DELETE しない", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(idle(`d:sched:${RUN1}:a`));
  await wait();

  assert.equal(calls.length, 5);
  assert.equal(
    summary(calls).at(-1),
    `DELETE /conversations/d:sched:${RUN1}:a`,
  );
});

test("idle が POST の完了より先に届いても、DELETE は POST の後に送る", async () => {
  const { calls, bridge, arrived, release, settled } = setup({
    defs: [definition({ name: "a" })],
    hold: ["POST"],
  });

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  bridge.onEvent(idle(`d:sched:${RUN1}:a`));
  release("POST");
  await settled();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:a`,
    `POST /conversations/d:sched:${RUN1}:a/inputs`,
    `DELETE /conversations/d:sched:${RUN1}:a`,
  ]);
});

test("idle の DELETE が失敗しても error を出すだけで、次の発火は始める", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    replies: { DELETE: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(idle(`d:sched:${RUN1}:a`));
  await wait();
  assert.ok(logs().some((log) => log.severityText === "ERROR"));

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 5);
});

test("ほかの接頭辞や sched でない会話の idle では DELETE しない", async () => {
  const { calls, bridge } = setup();

  bridge.onEvent(idle("x:sched:a"));
  bridge.onEvent(idle("d:123"));
  await wait();

  assert.equal(calls.length, 0);
});

test("POST が失敗したら会話を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:a`,
    `POST /conversations/d:sched:${RUN1}:a/inputs`,
    `DELETE /conversations/d:sched:${RUN1}:a`,
  ]);
});

test("PUT が失敗しても会話を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { PUT: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:a`,
    `DELETE /conversations/d:sched:${RUN1}:a`,
  ]);
});

test("失敗の後の DELETE が 500 でも error を出し、次の発火は始める", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)], DELETE: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 3);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 5);
});

test("既存の会話へは thread の親で設定を解決し、DELETE せずに送る", async () => {
  const { calls, bridge } = setup({
    defs: [
      definition({ name: "a", mode: "conversation", channel: "thread-1" }),
    ],
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-1",
      place: { kind: "thread", threadId: "thread-1", parentId: "chan-parent" },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    "PUT /conversations/d:thread-1",
    "POST /conversations/d:thread-1/inputs",
  ]);
  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "thread-model",
      effort: "conv-effort",
      systemPrompt: "会話の指示",
    },
  });
  assert.deepEqual(calls[1]?.body, { text: "朝の入力" });
});

test("既存の会話への注入の systemPrompt は場所の変数で置き換える", async () => {
  const places: unknown[] = [];
  const { calls, bridge } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    conversations: () => ({
      ...conversations,
      general: {
        ...conversations.general,
        body: "channel は {{discord.channel.id}}",
      },
    }),
    templateVars: {
      forGuild: async () => ({}),
      forPlace: async (place) => {
        places.push(place);
        return { "discord.channel.id": "chan-1" };
      },
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(places, [{ kind: "channel", channelId: "chan-1" }]);
  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "conv-model",
      effort: "conv-effort",
      systemPrompt: "channel は chan-1",
    },
  });
});

test("既存の会話への注入で PUT が失敗したら、原因を付けて通知する", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    replies: {
      PUT: [
        () =>
          Response.json(
            { type: "t", title: "t", status: 400, detail: "不正" },
            { status: 400 },
          ),
      ],
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, [
    {
      id: "d:chan-1",
      notice: {
        kind: "scheduler-failure",
        name: "a",
        stage: "send",
        cause: "server が 400 を返した。不正",
      },
    },
  ]);
});

test("既存の会話への注入で POST が失敗したら通知する", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.notice.kind, "scheduler-failure");
});

test("既存の会話への注入が成功したら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, []);
});

test("一時的な会話の失敗は通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, []);
});

test("送り先の channel を取得できなければ通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "missing" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, []);
});

test("既存の会話への注入は missing なら送らず error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "missing" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));
});

test("既存の会話への注入は別ギルドなら送らず error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-2",
      place: { kind: "channel", channelId: "chan-1" },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));
});

test("既存の会話への注入は lookup が例外なら送らず、名前と会話 ID を載せた error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => {
      throw new Error("fetch failed");
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
  const errors = logs().filter((log) => log.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["todaimori.scheduler.id"], "d:a");
  assert.equal(errors[0]?.attributes["todaimori.conversation.id"], "d:chan-1");
  assert.equal(
    errors[0]?.attributes["todaimori.scheduler.trigger"],
    "schedule",
  );
});

test("既存の会話への注入は送信できない channel なら送らず、名前と会話 ID を載せた error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "unsendable" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
  const errors = logs().filter((log) => log.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["todaimori.scheduler.id"], "d:a");
  assert.equal(errors[0]?.attributes["todaimori.conversation.id"], "d:chan-1");
});

test("once は schedule の発火で定義のファイルを消す", async () => {
  const { bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.deepEqual(removed, ["/schedulers/a.md"]);
});

test("once はイベントだけ true なら消さず、双方の値を載せた warn を出す", async () => {
  const { bridge, removed, logs } = setup({
    defs: [definition({ name: "a", once: false })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.deepEqual(removed, []);
  const warns = logs().filter((log) => log.severityText === "WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0]?.attributes["todaimori.scheduler.id"], "d:a");
  assert.equal(warns[0]?.attributes["todaimori.scheduler.once"], "true");
  assert.equal(warns[0]?.attributes["todaimori.scheduler.local_once"], "false");
});

test("once は手元だけ true なら消さず、双方の値を載せた warn を出す", async () => {
  const { bridge, removed, logs } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", false));
  await wait();

  assert.deepEqual(removed, []);
  const warns = logs().filter((log) => log.severityText === "WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0]?.attributes["todaimori.scheduler.id"], "d:a");
  assert.equal(warns[0]?.attributes["todaimori.scheduler.once"], "false");
  assert.equal(warns[0]?.attributes["todaimori.scheduler.local_once"], "true");
});

test("once は manual の発火では消さない", async () => {
  const { bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "manual", "朝の入力", true));
  await wait();

  assert.deepEqual(removed, []);
});

test("once は送信に失敗した発火でも消す", async () => {
  const { calls, bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
    replies: { PUT: [status(500)] },
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.equal(calls.length, 2);
  assert.deepEqual(removed, ["/schedulers/a.md"]);
});

test("once のファイルを消せなくても入力は送る", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", once: true })],
    removeFile: async () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    },
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.equal(calls.length, 2);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));
});

test("once のファイルが既に無ければ error を出さない", async () => {
  const { bridge, logs } = setup({
    defs: [definition({ name: "a", once: true })],
    removeFile: async () => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    },
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.ok(!logs().some((log) => log.severityText === "ERROR"));
});

test("既存の会話への注入で送信より前の処理が例外で落ちたら、処理の失敗の見出しで通知する", async () => {
  const { calls, bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    conversations: () => {
      throw new Error("設定を読めない");
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
  assert.deepEqual(notices, [
    {
      id: "d:chan-1",
      notice: {
        kind: "scheduler-failure",
        name: "a",
        stage: "process",
        cause: "設定を読めない",
      },
    },
  ]);
});

test("既存の会話への注入で送信の失敗は、入力を送れなかった見出しのまま通知する", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(
    notices.map((n) => [n.notice.kind, "stage" in n.notice && n.notice.stage]),
    [["scheduler-failure", "send"]],
  );
});

test("既存の会話への注入は、送り先が投稿できない種類なら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "unsendable" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, []);
});

test("既存の会話への注入は、対象外のギルドなら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-2",
      place: { kind: "channel", channelId: "chan-1" },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(notices, []);
});

const ephemeralWithChannel = () =>
  definition({ name: "a", mode: "ephemeral", channel: "chan-1" });

test("channel を持つ一時的な会話は検査を通れば forPlace の変数で system prompt を作って送る", async () => {
  const places: unknown[] = [];
  const guildCalls: number[] = [];
  const { calls, bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    general: {
      path: "/schedulers/general.md",
      model: "sched-model",
      effort: "sched-effort",
      body: "channel は {{discord.channel.id}}",
    },
    templateVars: {
      forGuild: async () => {
        guildCalls.push(1);
        return {};
      },
      forPlace: async (place) => {
        places.push(place);
        return { "discord.channel.id": "chan-1" };
      },
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN1}:a`,
    `POST /conversations/d:sched:${RUN1}:a/inputs`,
  ]);
  assert.deepEqual(places, [{ kind: "channel", channelId: "chan-1" }]);
  assert.deepEqual(guildCalls, []);
  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "sched-model",
      effort: "sched-effort",
      systemPrompt: "channel は chan-1",
    },
  });
  // 本文 (input) は置き換えない。
  assert.deepEqual(calls[1]?.body, { text: "朝の入力" });
  assert.deepEqual(notices, []);
});

test("channel を持たない一時的な会話は forGuild を使う", async () => {
  const guildCalls: number[] = [];
  const { bridge } = setup({
    defs: [definition({ name: "a" })],
    templateVars: {
      forGuild: async () => {
        guildCalls.push(1);
        return {};
      },
      forPlace: async () => {
        throw new Error("呼ばれない");
      },
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(guildCalls, [1]);
});

test("channel を持つ一時的な会話は、送り先を検査して通らなければ発火を捨てる", async () => {
  const lookups: Record<string, () => Promise<PlaceLookup>> = {
    reject: async () => {
      throw new Error("Unknown Channel");
    },
    missing: async () => ({ kind: "missing" }),
    unsendable: async () => ({ kind: "unsendable" }),
    otherGuild: async () => ({
      kind: "ok",
      guildId: "guild-2",
      place: { kind: "channel", channelId: "chan-1" },
    }),
  };
  for (const [label, lookup] of Object.entries(lookups)) {
    const { calls, bridge, logs, notices } = setup({
      defs: [ephemeralWithChannel()],
      lookup,
    });

    bridge.onEvent(triggered("d:a"));
    await wait();

    assert.equal(calls.length, 0, label);
    assert.ok(
      logs().some((log) => log.severityText === "ERROR"),
      label,
    );
    assert.deepEqual(notices, [], label);
  }
});

test("検査で捨てた発火は DELETE せず、次の発火は始まる", async () => {
  let ok = false;
  const { calls, bridge } = setup({
    defs: [ephemeralWithChannel()],
    lookup: async () =>
      ok
        ? {
            kind: "ok",
            guildId: "guild-1",
            place: { kind: "channel", channelId: "chan-1" },
          }
        : { kind: "missing" },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  ok = true;
  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    `PUT /conversations/d:sched:${RUN2}:a`,
    `POST /conversations/d:sched:${RUN2}:a/inputs`,
  ]);
});

test("channel を持つ一時的な会話で POST が失敗したら、原因を付けて通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.id, `d:sched:${RUN1}:a`);
  assert.equal(notices[0]?.notice.kind, "scheduler-failure");
  assert.equal(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
    "send",
  );
});

test("channel を持つ一時的な会話で処理が例外になったら process として通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    templateVars: {
      forGuild: async () => ({}),
      forPlace: async () => {
        throw new Error("変数を作れない");
      },
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(notices.length, 1);
  assert.equal(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
    "process",
  );
});

test("channel を持つ一時的な会話で model と effort を決められなければ process として通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    general: null,
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(notices.length, 1);
  assert.equal(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
    "process",
  );
});

const exited = (
  stdout: string,
  code = 0,
  extra: { stderrTail?: string; truncated?: boolean } = {},
): CommandResult => ({
  kind: "exit",
  code,
  signal: null,
  stdout,
  stderrTail: extra.stderrTail ?? "",
  truncated: extra.truncated ?? false,
});

const commandDefinition = (
  values: Partial<SchedulerDefinition> = {},
): SchedulerDefinition =>
  definition({
    name: "a",
    mode: "command",
    channel: "chan-1",
    body: "df -h /",
    ...values,
  });

test("command は手元の body を設定ディレクトリで実行し、イベントの input は使わない", async () => {
  const received: CommandOptions[] = [];
  const { bridge, calls, settled } = setup({
    defs: [commandDefinition()],
    runCommand: async (options) => {
      received.push(options);
      return exited("");
    },
  });

  bridge.onEvent(triggered("d:a", "schedule", "乗っ取られた入力"));
  await settled();

  assert.deepEqual(received, [
    {
      command: "df -h /",
      cwd: "/config",
      timeoutMs: 300_000,
      maxStdout: received[0]?.maxStdout ?? 0,
    },
  ]);
  assert.ok((received[0]?.maxStdout ?? 0) > 10_000);
  // server へは何も送らない。
  assert.deepEqual(calls, []);
});

test("command の timeout は秒で指定でき、ミリ秒にして渡す", async () => {
  const received: CommandOptions[] = [];
  const { bridge, settled } = setup({
    defs: [commandDefinition({ timeout: 7 })],
    runCommand: async (options) => {
      received.push(options);
      return exited("");
    },
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.equal(received[0]?.timeoutMs, 7000);
});

test("command の stdout を一意な ID で postText へ渡す", async () => {
  const { bridge, posted, notices, settled } = setup({
    defs: [commandDefinition()],
    runCommand: async () => exited("出力", 0, { truncated: true }),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(posted, [
    {
      id: `d:sched:${RUN1}:a`,
      output: { text: "出力", truncated: true },
    },
  ]);
  assert.deepEqual(notices, []);
});

test("command の stdout が空なら投稿しない", async () => {
  const { bridge, posted, notices, settled } = setup({
    defs: [commandDefinition()],
    runCommand: async () => exited("  \n"),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(posted, []);
  assert.deepEqual(notices, []);
});

test("command の失敗は process として終了コードと stderr を通知し、error を出す", async () => {
  const { bridge, posted, notices, logs, settled } = setup({
    defs: [commandDefinition()],
    runCommand: async () => exited("", 2, { stderrTail: "boom" }),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(posted, []);
  assert.deepEqual(notices, [
    {
      id: `d:sched:${RUN1}:a`,
      notice: {
        kind: "scheduler-failure",
        name: "a",
        stage: "process",
        cause: "終了コード 2\nboom",
      },
    },
  ]);
  assert.equal(logs().filter((log) => log.severityText === "ERROR").length, 1);
});

test("command の時間切れと起動の失敗も通知する", async () => {
  const results: CommandResult[] = [
    { kind: "timeout", stderrTail: "" },
    { kind: "spawn-error", message: "spawn sh ENOENT" },
  ];
  const { bridge, notices, settled } = setup({
    defs: [commandDefinition({ timeout: 5 })],
    runCommand: async () => results.shift() ?? exited(""),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();
  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(
    notices.map((n) => (n.notice as { cause?: string }).cause),
    ["5 秒で時間切れになった。", "コマンドを起動できなかった: spawn sh ENOENT"],
  );
});

test("command は channel が無ければ投稿も通知もせず、ログだけ出す", async () => {
  const { bridge, posted, notices, logs, settled } = setup({
    defs: [commandDefinition({ channel: undefined })],
    runCommand: async () => exited("出力"),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(posted, []);
  assert.deepEqual(notices, []);
  assert.ok(logs().some((log) => log.severityText === "INFO"));
});

test("command は失敗しても channel が無ければ通知しない", async () => {
  const { bridge, notices, logs, settled } = setup({
    defs: [commandDefinition({ channel: undefined })],
    runCommand: async () => exited("", 1),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(notices, []);
  assert.equal(logs().filter((log) => log.severityText === "ERROR").length, 1);
});

test("command は実行中の同じ名前の発火を飛ばし、終わった後なら実行する", async () => {
  let release: () => void = () => {};
  let runs = 0;
  const { bridge, logs, settled } = setup({
    defs: [commandDefinition()],
    runCommand: () => {
      runs += 1;
      return new Promise<CommandResult>((resolve) => {
        release = () => resolve(exited(""));
      });
    },
  });

  bridge.onEvent(triggered("d:a"));
  await settled();
  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.equal(runs, 1);
  assert.equal(logs().filter((log) => log.severityText === "WARN").length, 1);

  release();
  await settled();
  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.equal(runs, 2);
});

test("command は validatePlace に失敗したら実行せず、次の発火は実行する", async () => {
  let runs = 0;
  let ok = false;
  const { bridge, notices, settled } = setup({
    defs: [commandDefinition()],
    lookup: async () =>
      ok
        ? {
            kind: "ok",
            guildId: "guild-1",
            place: { kind: "channel", channelId: "chan-1" },
          }
        : { kind: "missing" },
    runCommand: async () => {
      runs += 1;
      return exited("");
    },
  });

  bridge.onEvent(triggered("d:a"));
  await settled();
  assert.equal(runs, 0);
  assert.deepEqual(notices, []);

  ok = true;
  bridge.onEvent(triggered("d:a"));
  await settled();
  assert.equal(runs, 1);
});

test("command の本文と stdout はログに載せない", async () => {
  const { bridge, lines, settled } = setup({
    defs: [commandDefinition({ body: "echo SECRET_BODY" })],
    runCommand: async () => exited("SECRET_OUTPUT"),
  });

  bridge.onEvent(triggered("d:a", "schedule", "SECRET_INPUT"));
  await settled();

  const text = lines.join("\n");
  assert.ok(!text.includes("SECRET_BODY"));
  assert.ok(!text.includes("SECRET_OUTPUT"));
  assert.ok(!text.includes("SECRET_INPUT"));
});

test("command の once の定義ファイルは発火で消す", async () => {
  const { bridge, removed, settled } = setup({
    defs: [commandDefinition({ once: true })],
    runCommand: async () => exited(""),
  });

  bridge.onEvent(triggered("d:a", "schedule", "x", true));
  await settled();

  assert.deepEqual(removed, ["/schedulers/a.md"]);
});

test("command が stopped で終わったら通知せず、投稿もしない", async () => {
  const { bridge, posted, notices, settled } = setup({
    defs: [commandDefinition()],
    runCommand: async () => ({ kind: "stopped" }),
  });

  bridge.onEvent(triggered("d:a"));
  await settled();

  assert.deepEqual(posted, []);
  assert.deepEqual(notices, []);
});
