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

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

type Reply = () => Response;

function setup(
  options: {
    defs?: SchedulerDefinition[];
    replies?: Partial<Record<Method, Reply[]>>;
    // この method の要求は、release を呼ぶまで応答を止める。
    hold?: Method[];
    busy?: (id: string) => boolean;
    lookup?: (channelId: string) => Promise<PlaceLookup>;
    removeFile?: (path: string) => Promise<void>;
    general?: Settings["schedulers"]["general"];
    conversations?: () => Settings["conversations"];
    templateVars?: TemplateVars;
  } = {},
) {
  const calls: Call[] = [];
  const removed: string[] = [];
  const notices: { id: string; notice: Notice }[] = [];
  const { logger, logs } = collectingLogger("DEBUG");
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
    isBusy: options.busy ?? (() => false),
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
  return { calls, bridge, logs, removed, notices, arrived, release, settled };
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

test("一時的な会話は DELETE、PUT、POST の順で送る", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "morning", model: "own-model" })],
  });

  bridge.onEvent(triggered("d:morning"));
  await wait();

  assert.deepEqual(summary(calls), [
    "DELETE /conversations/d:sched:morning",
    "PUT /conversations/d:sched:morning",
    "POST /conversations/d:sched:morning/inputs",
  ]);
  assert.deepEqual(calls[1]?.body, {
    config: {
      model: "own-model",
      effort: "sched-effort",
      systemPrompt: "定期実行の指示",
    },
  });
  assert.deepEqual(calls[2]?.body, { text: "朝の入力" });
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

  assert.deepEqual(calls[1]?.body, {
    config: {
      model: "sched-model",
      effort: "sched-effort",
      systemPrompt: "guild は guild-1、channel は {{discord.channel.id}}。",
    },
  });
});

test("model と effort を決められなければ、DELETE だけして PUT も POST もせず error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    general: null,
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), ["DELETE /conversations/d:sched:a"]);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));
});

test("trigger が manual でも同じ流れで送る", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a", "manual"));
  await wait();

  assert.equal(calls.length, 3);
});

test("DELETE が 404 でも続行する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { DELETE: [status(404)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(
    summary(calls).map((c) => c.split(" ")[0]),
    ["DELETE", "PUT", "POST"],
  );
});

test("DELETE が 500 なら PUT せず、次の発火は飛ばさない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { DELETE: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.deepEqual(summary(calls), ["DELETE /conversations/d:sched:a"]);

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 4);
});

test("conversation.idle の前に来た 2 件目は飛ばす", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 3);
  assert.ok(logs().some((log) => log.severityText === "WARN"));
});

test("isBusy が true なら 1 件目でも飛ばす", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    busy: () => true,
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 0);
});

test("conversation.idle で DELETE し、その後の発火は飛ばさない", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(idle("d:sched:a"));
  await wait();
  assert.equal(summary(calls).at(-1), "DELETE /conversations/d:sched:a");
  assert.equal(calls.length, 4);

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 7);
});

test("ほかの接頭辞や sched でない会話の idle では DELETE しない", async () => {
  const { calls, bridge } = setup();

  bridge.onEvent(idle("x:sched:a"));
  bridge.onEvent(idle("d:123"));
  await wait();

  assert.equal(calls.length, 0);
});

test("onOpen の後は idle を受けていなくても飛ばさない", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onOpen();
  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(calls.length, 6);
});

test("POST が失敗したら次の発火は飛ばさない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();

  // 1 回目は失敗して後始末の DELETE が足される。2 回目は成功する。
  assert.deepEqual(summary(calls), [
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "POST /conversations/d:sched:a/inputs",
    "DELETE /conversations/d:sched:a",
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "POST /conversations/d:sched:a/inputs",
  ]);
});

test("POST が返る前に onOpen が来ても、次の発火は飛ばす", async () => {
  const { calls, bridge, logs, arrived, release, settled } = setup({
    defs: [definition({ name: "a" })],
    hold: ["POST"],
  });

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  bridge.onOpen();
  bridge.onEvent(triggered("d:a"));
  release("POST");
  await settled();

  assert.deepEqual(summary(calls), [
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "POST /conversations/d:sched:a/inputs",
  ]);
  assert.ok(logs().some((log) => log.severityText === "WARN"));
});

test("POST が返る前に onOpen が来た実行も、受理の後の idle で DELETE し、その後の発火は飛ばさない", async () => {
  const { calls, bridge, arrived, release, settled } = setup({
    defs: [definition({ name: "a" })],
    hold: ["POST"],
  });

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  bridge.onOpen();
  release("POST");
  await settled();
  bridge.onEvent(idle("d:sched:a"));
  await settled();
  assert.equal(calls.length, 4);
  assert.equal(summary(calls).at(-1), "DELETE /conversations/d:sched:a");

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  release("POST");
  await settled();
  assert.equal(calls.length, 7);
});

test("idle が POST の完了より先に届いたら、印を作り直さず、次の発火は飛ばさない", async () => {
  const { calls, bridge, arrived, release, settled } = setup({
    defs: [definition({ name: "a" })],
    hold: ["POST"],
  });

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  bridge.onEvent(idle("d:sched:a"));
  release("POST");
  await settled();
  assert.equal(calls.length, 4);

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  release("POST");
  await settled();
  assert.equal(calls.length, 7);
});

test("POST が失敗したら会話を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.deepEqual(summary(calls), [
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "POST /conversations/d:sched:a/inputs",
    "DELETE /conversations/d:sched:a",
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
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "DELETE /conversations/d:sched:a",
  ]);
});

test("失敗の後の DELETE が 500 でも、次の発火は飛ばさない", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    replies: {
      POST: [status(500)],
      DELETE: [status(204), status(500)],
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 4);
  assert.ok(logs().some((log) => log.severityText === "ERROR"));

  bridge.onEvent(triggered("d:a"));
  await wait();
  assert.equal(calls.length, 7);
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

test("once は飛ばした発火でも消す", async () => {
  const { calls, bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
    busy: () => true,
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  assert.equal(calls.length, 0);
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

  assert.equal(calls.length, 3);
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
    "DELETE /conversations/d:sched:a",
    "PUT /conversations/d:sched:a",
    "POST /conversations/d:sched:a/inputs",
  ]);
  assert.deepEqual(places, [{ kind: "channel", channelId: "chan-1" }]);
  assert.deepEqual(guildCalls, []);
  assert.deepEqual(calls[1]?.body, {
    config: {
      model: "sched-model",
      effort: "sched-effort",
      systemPrompt: "channel は chan-1",
    },
  });
  // 本文 (input) は置き換えない。
  assert.deepEqual(calls[2]?.body, { text: "朝の入力" });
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

test("検査で捨てた発火の後でも、次の発火は飛ばされない", async () => {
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

  assert.equal(calls.length, 3);
});

test("channel を持つ一時的な会話で POST が失敗したら、原因を付けて通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.id, "d:sched:a");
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

test("channel を持つ一時的な会話で DELETE が失敗したら process として通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    replies: { DELETE: [status(500)] },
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
