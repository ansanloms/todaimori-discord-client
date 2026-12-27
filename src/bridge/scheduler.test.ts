import { expect, test } from "bun:test";
import type { ServerEvent } from "../server/events.ts";
import { createSchedulerBridge } from "./scheduler.ts";
import { createSender } from "./send.ts";
import type { Notice } from "../discord/notice.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import { createApi } from "../server/api.ts";
import type {
  PermissionMode,
  SchedulerDefinition,
  Settings,
} from "../settings/load.ts";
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
  vc: null,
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
  let runs = 0;

  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    inflight += 1;
    try {
      const request = new Request(input as Request, init);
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
  }) as unknown as typeof fetch;
  const api = createApi("http://server.test", { fetch: fetchFn });
  const sender = createSender({ api, logger });
  const registered = new Map<
    string,
    { conversationId: string; userId: string }
  >();
  let nextCorrelation = 0;
  const speakers = {
    register: (conversationId: string, userId: string) => {
      const correlationId = `c${nextCorrelation++}`;
      registered.set(correlationId, { conversationId, userId });
      return correlationId;
    },
    cancel: (correlationId: string) => void registered.delete(correlationId),
    // 登録中の宛先を、登録順に返す。
    all: (conversationId: string) =>
      [...registered.values()]
        .filter((entry) => entry.conversationId === conversationId)
        .map((entry) => entry.userId),
  };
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
    lookupPlace:
      options.lookup ??
      (async () => ({
        kind: "ok",
        guildId: "guild-1",
        place: { kind: "channel", channelId: "chan-1", voice: false },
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
    speakers,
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
    removed,
    notices,
    arrived,
    release,
    settled,
    speakers,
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

  expect(calls.length).toBe(0);
});

test("定義に無い名前は無視して warn を出す", async () => {
  const { calls, bridge, logs } = setup();

  bridge.onEvent(triggered("d:missing"));
  await wait();

  expect(calls.length).toBe(0);
  expect(logs().some((log) => log.severityText === "WARN")).toBe(true);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(false);
});

test("一時的な会話は PUT、POST の順で送り、DELETE しない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "morning", model: "own-model" })],
  });

  bridge.onEvent(triggered("d:morning"));
  await wait();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}::morning`,
    `POST /conversations/d:sched:${RUN1}::morning/inputs`,
  ]);
  expect(calls[0]?.body).toStrictEqual({
    config: {
      model: "own-model",
      effort: "sched-effort",
      systemPrompt: "定期実行の指示",
    },
  });
  expect(calls[1]?.body).toStrictEqual({ text: "朝の入力" });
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

  expect(calls[0]?.body).toStrictEqual({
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

  expect(summary(calls)).toStrictEqual([
    `DELETE /conversations/d:sched:${RUN1}::a`,
  ]);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);
});

test("trigger が manual でも同じ流れで送る", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a", "manual"));
  await wait();

  expect(calls.length).toBe(2);
});

test("実行中に同じ名前の発火が来ても飛ばさず、別の ID で始める", async () => {
  const { calls, bridge, logs } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}::a`,
    `POST /conversations/d:sched:${RUN1}::a/inputs`,
    `PUT /conversations/d:sched:${RUN2}::a`,
    `POST /conversations/d:sched:${RUN2}::a/inputs`,
  ]);
  expect(logs().some((log) => log.severityText === "WARN")).toBe(false);
});

test("conversation.idle でその ID を DELETE し、ほかの実行の会話は DELETE しない", async () => {
  const { calls, bridge } = setup({ defs: [definition({ name: "a" })] });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(idle(`d:sched:${RUN1}::a`));
  await wait();

  expect(calls.length).toBe(5);
  expect(summary(calls).at(-1)).toBe(
    `DELETE /conversations/d:sched:${RUN1}::a`,
  );
});

test("idle が POST の完了より先に届いても、DELETE は POST の後に送る", async () => {
  const { calls, bridge, arrived, release, settled } = setup({
    defs: [definition({ name: "a" })],
    hold: ["POST"],
  });

  bridge.onEvent(triggered("d:a"));
  await arrived("POST");
  bridge.onEvent(idle(`d:sched:${RUN1}::a`));
  release("POST");
  await settled();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}::a`,
    `POST /conversations/d:sched:${RUN1}::a/inputs`,
    `DELETE /conversations/d:sched:${RUN1}::a`,
  ]);
});

test("idle の DELETE が失敗しても error を出すだけで、次の発火は始める", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    replies: { DELETE: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  bridge.onEvent(idle(`d:sched:${RUN1}::a`));
  await wait();
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);

  bridge.onEvent(triggered("d:a"));
  await wait();
  expect(calls.length).toBe(5);
});

test("ほかの接頭辞や sched でない会話の idle では DELETE しない", async () => {
  const { calls, bridge } = setup();

  bridge.onEvent(idle("x:sched:a"));
  bridge.onEvent(idle("d:123"));
  await wait();

  expect(calls.length).toBe(0);
});

test("POST が失敗したら会話を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}::a`,
    `POST /conversations/d:sched:${RUN1}::a/inputs`,
    `DELETE /conversations/d:sched:${RUN1}::a`,
  ]);
});

test("PUT が失敗しても会話を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "a" })],
    replies: { PUT: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}::a`,
    `DELETE /conversations/d:sched:${RUN1}::a`,
  ]);
});

test("失敗の後の DELETE が 500 でも error を出し、次の発火は始める", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)], DELETE: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  expect(calls.length).toBe(3);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);

  bridge.onEvent(triggered("d:a"));
  await wait();
  expect(calls.length).toBe(5);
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

  expect(summary(calls)).toStrictEqual([
    "PUT /conversations/d:thread-1",
    "POST /conversations/d:thread-1/inputs",
  ]);
  expect(calls[0]?.body).toStrictEqual({
    config: {
      model: "thread-model",
      effort: "conv-effort",
      systemPrompt: "会話の指示",
    },
  });
  expect(calls[1]?.body).toStrictEqual({ text: "朝の入力", synthetic: true });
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

  expect(places).toStrictEqual([
    { kind: "channel", channelId: "chan-1", voice: false },
  ]);
  expect(calls[0]?.body).toStrictEqual({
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

  expect(notices).toStrictEqual([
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

  expect(notices.length).toBe(1);
  expect(notices[0]?.notice.kind).toBe("scheduler-failure");
});

test("既存の会話への注入が成功したら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices).toStrictEqual([]);
});

test("一時的な会話の失敗は通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a" })],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices).toStrictEqual([]);
});

test("送り先の channel を取得できなければ通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "missing" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices).toStrictEqual([]);
});

test("既存の会話への注入は missing なら送らず error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "missing" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(calls.length).toBe(0);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);
});

test("既存の会話への注入は別ギルドなら送らず error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-2",
      place: { kind: "channel", channelId: "chan-1", voice: false },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(calls.length).toBe(0);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);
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

  expect(calls.length).toBe(0);
  const errors = logs().filter((log) => log.severityText === "ERROR");
  expect(errors.length).toBe(1);
  expect(errors[0]?.attributes["todaimori.scheduler.id"]).toBe("d:a");
  expect(errors[0]?.attributes["todaimori.conversation.id"]).toBe("d:chan-1");
  expect(errors[0]?.attributes["todaimori.scheduler.trigger"]).toBe("schedule");
});

test("既存の会話への注入は送信できない channel なら送らず、名前と会話 ID を載せた error を出す", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "unsendable" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(calls.length).toBe(0);
  const errors = logs().filter((log) => log.severityText === "ERROR");
  expect(errors.length).toBe(1);
  expect(errors[0]?.attributes["todaimori.scheduler.id"]).toBe("d:a");
  expect(errors[0]?.attributes["todaimori.conversation.id"]).toBe("d:chan-1");
});

test("once は schedule の発火で定義のファイルを消す", async () => {
  const { bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  expect(removed).toStrictEqual(["/schedulers/a.md"]);
});

test("once はイベントだけ true なら消さず、双方の値を載せた warn を出す", async () => {
  const { bridge, removed, logs } = setup({
    defs: [definition({ name: "a", once: false })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  expect(removed).toStrictEqual([]);
  const warns = logs().filter((log) => log.severityText === "WARN");
  expect(warns.length).toBe(1);
  expect(warns[0]?.attributes["todaimori.scheduler.id"]).toBe("d:a");
  expect(warns[0]?.attributes["todaimori.scheduler.once"]).toBe("true");
  expect(warns[0]?.attributes["todaimori.scheduler.local_once"]).toBe("false");
});

test("once は手元だけ true なら消さず、双方の値を載せた warn を出す", async () => {
  const { bridge, removed, logs } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", false));
  await wait();

  expect(removed).toStrictEqual([]);
  const warns = logs().filter((log) => log.severityText === "WARN");
  expect(warns.length).toBe(1);
  expect(warns[0]?.attributes["todaimori.scheduler.id"]).toBe("d:a");
  expect(warns[0]?.attributes["todaimori.scheduler.once"]).toBe("false");
  expect(warns[0]?.attributes["todaimori.scheduler.local_once"]).toBe("true");
});

test("once は manual の発火では消さない", async () => {
  const { bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
  });

  bridge.onEvent(triggered("d:a", "manual", "朝の入力", true));
  await wait();

  expect(removed).toStrictEqual([]);
});

test("once は送信に失敗した発火でも消す", async () => {
  const { calls, bridge, removed } = setup({
    defs: [definition({ name: "a", once: true })],
    replies: { PUT: [status(500)] },
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  expect(calls.length).toBe(2);
  expect(removed).toStrictEqual(["/schedulers/a.md"]);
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

  expect(calls.length).toBe(2);
  expect(logs().some((log) => log.severityText === "ERROR")).toBe(true);
});

test("once のファイルの削除が同期で throw しても入力は送る", async () => {
  const { calls, bridge, logs } = setup({
    defs: [definition({ name: "a", once: true })],
    removeFile: () => {
      throw new Error("sync");
    },
  });

  bridge.onEvent(triggered("d:a", "schedule", "朝の入力", true));
  await wait();

  expect(calls.length).toBe(2);
  expect(
    logs().some(
      (log) =>
        log.severityText === "ERROR" &&
        JSON.stringify(log).includes("once の定義ファイルを削除できなかった。"),
    ),
  ).toBe(true);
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

  expect(!logs().some((log) => log.severityText === "ERROR")).toBe(true);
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

  expect(calls.length).toBe(0);
  expect(notices).toStrictEqual([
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

  expect(
    notices.map((n) => [n.notice.kind, "stage" in n.notice && n.notice.stage]),
  ).toStrictEqual([["scheduler-failure", "send"]]);
});

test("既存の会話への注入は、送り先が投稿できない種類なら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({ kind: "unsendable" }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices).toStrictEqual([]);
});

test("既存の会話への注入は、対象外のギルドなら通知しない", async () => {
  const { bridge, notices } = setup({
    defs: [definition({ name: "a", mode: "conversation", channel: "chan-1" })],
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-2",
      place: { kind: "channel", channelId: "chan-1", voice: false },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices).toStrictEqual([]);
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

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN1}:chan-1:a`,
    `POST /conversations/d:sched:${RUN1}:chan-1:a/inputs`,
  ]);
  expect(places).toStrictEqual([
    { kind: "channel", channelId: "chan-1", voice: false },
  ]);
  expect(guildCalls).toStrictEqual([]);
  expect(calls[0]?.body).toStrictEqual({
    config: {
      model: "sched-model",
      effort: "sched-effort",
      systemPrompt: "channel は chan-1",
    },
  });
  // 本文 (input) は置き換えない。
  expect(calls[1]?.body).toStrictEqual({ text: "朝の入力" });
  expect(notices).toStrictEqual([]);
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

  expect(guildCalls).toStrictEqual([1]);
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
      place: { kind: "channel", channelId: "chan-1", voice: false },
    }),
  };
  for (const [label, lookup] of Object.entries(lookups)) {
    const { calls, bridge, logs, notices } = setup({
      defs: [ephemeralWithChannel()],
      lookup,
    });

    bridge.onEvent(triggered("d:a"));
    await wait();

    expect(calls.length, label).toBe(0);
    expect(
      logs().some((log) => log.severityText === "ERROR"),
      label,
    ).toBe(true);
    expect(notices, label).toStrictEqual([]);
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
            place: { kind: "channel", channelId: "chan-1", voice: false },
          }
        : { kind: "missing" },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();
  ok = true;
  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:sched:${RUN2}:chan-1:a`,
    `POST /conversations/d:sched:${RUN2}:chan-1:a/inputs`,
  ]);
});

test("channel を持つ一時的な会話で POST が失敗したら、原因を付けて通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices.length).toBe(1);
  expect(notices[0]?.id).toBe(`d:sched:${RUN1}:chan-1:a`);
  expect(notices[0]?.notice.kind).toBe("scheduler-failure");
  expect(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
  ).toBe("send");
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

  expect(notices.length).toBe(1);
  expect(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
  ).toBe("process");
});

test("channel を持つ一時的な会話で model と effort を決められなければ process として通知する", async () => {
  const { bridge, notices } = setup({
    defs: [ephemeralWithChannel()],
    general: null,
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(notices.length).toBe(1);
  expect(
    notices[0]?.notice.kind === "scheduler-failure" && notices[0].notice.stage,
  ).toBe("process");
});

test("一時的な会話の permissionMode は、定義の値、general の値、定義が general を上書き、どこにも無ければキーなしの順で決まる", async () => {
  const general = (permissionMode?: PermissionMode) => ({
    path: "/schedulers/general.md",
    model: "sched-model",
    effort: "sched-effort",
    body: "",
    ...(permissionMode === undefined ? {} : { permissionMode }),
  });
  const config = async (
    def: Partial<SchedulerDefinition>,
    generalMode?: PermissionMode,
  ) => {
    const { calls, bridge } = setup({
      defs: [definition({ name: "a", ...def })],
      general: general(generalMode),
    });
    bridge.onEvent(triggered("d:a"));
    await wait();
    const body = calls[0]?.body as { config: Record<string, unknown> };
    return body.config;
  };

  expect((await config({ permissionMode: "plan" })).permissionMode).toBe(
    "plan",
  );
  expect((await config({}, "acceptEdits")).permissionMode).toBe("acceptEdits");
  expect(
    (await config({ permissionMode: "plan" }, "acceptEdits")).permissionMode,
  ).toBe("plan");
  const none = await config({});
  expect("permissionMode" in none).toBe(false);
});

test("既存の会話への注入は会話の側の permissionMode を載せる", async () => {
  const { calls, bridge } = setup({
    defs: [
      definition({ name: "a", mode: "conversation", channel: "thread-1" }),
    ],
    conversations: () => ({
      ...conversations,
      general: { ...conversations.general, permissionMode: "dontAsk" },
    }),
    lookup: async () => ({
      kind: "ok",
      guildId: "guild-1",
      place: { kind: "thread", threadId: "thread-1", parentId: "chan-parent" },
    }),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(calls[0]?.body).toStrictEqual({
    config: {
      model: "thread-model",
      effort: "conv-effort",
      systemPrompt: "会話の指示",
      permissionMode: "dontAsk",
    },
  });
});

const MENTION_CONVERSATIONS = (
  mention?: boolean | string,
): Settings["conversations"] => ({
  ...conversations,
  general: {
    ...conversations.general,
    ...(mention === undefined ? {} : { mention }),
  },
});

const injection = (mention?: string | false) =>
  definition({
    name: "a",
    mode: "conversation",
    channel: "chan-1",
    ...(mention === undefined ? {} : { mention }),
  });

test("mention の ID がある一時的な会話は、その ID を登録して correlationId を載せる", async () => {
  const { calls, bridge, speakers } = setup({
    defs: [{ ...ephemeralWithChannel(), mention: "111" }],
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  const id = `d:sched:${RUN1}:chan-1:a`;
  expect(speakers.all(id)).toStrictEqual(["111"]);
  expect(calls[1]?.body).toStrictEqual({
    text: "朝の入力",
    correlationId: "c0",
  });
});

test("mention が無い一時的な会話は登録せず、correlationId を載せない", async () => {
  const { calls, bridge, speakers } = setup({
    defs: [ephemeralWithChannel()],
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all(`d:sched:${RUN1}:chan-1:a`)).toStrictEqual([]);
  expect(calls[1]?.body).toStrictEqual({ text: "朝の入力" });
});

test("既存の会話への注入は、schedulers/ の ID を使う (会話が true でも)", async () => {
  const { calls, bridge, speakers } = setup({
    defs: [injection("111")],
    conversations: () => MENTION_CONVERSATIONS(true),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all("d:chan-1")).toStrictEqual(["111"]);
  expect(calls[1]?.body).toStrictEqual({
    text: "朝の入力",
    synthetic: true,
    correlationId: "c0",
  });
});

test("既存の会話への注入は、schedulers/ に無ければ会話の ID を使う", async () => {
  const { bridge, speakers } = setup({
    defs: [injection()],
    conversations: () => MENTION_CONVERSATIONS("222"),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all("d:chan-1")).toStrictEqual(["222"]);
});

test("既存の会話への注入は、schedulers/ が false なら会話が ID でも登録しない", async () => {
  const { calls, bridge, speakers } = setup({
    defs: [injection(false)],
    conversations: () => MENTION_CONVERSATIONS("222"),
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all("d:chan-1")).toStrictEqual([]);
  expect(calls[1]?.body).toStrictEqual({ text: "朝の入力", synthetic: true });
});

test("既存の会話への注入は、schedulers/ に無く会話が true か省略なら登録しない", async () => {
  for (const mention of [true, undefined]) {
    const { bridge, speakers } = setup({
      defs: [injection()],
      conversations: () => MENTION_CONVERSATIONS(mention),
    });

    bridge.onEvent(triggered("d:a"));
    await wait();

    expect(speakers.all("d:chan-1")).toStrictEqual([]);
  }
});

test("server が入力を拒否したら登録を取り除く", async () => {
  const { bridge, speakers } = setup({
    defs: [injection("111")],
    replies: { POST: [status(500)] },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all("d:chan-1")).toStrictEqual([]);
});

test("mode が ephemeral の通信が失敗したら登録を取り除く", async () => {
  const { bridge, speakers } = setup({
    defs: [
      definition({
        name: "a",
        mode: "ephemeral",
        channel: "chan-1",
        mention: "111",
      }),
    ],
    replies: {
      POST: [
        () => {
          throw new Error("network");
        },
      ],
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all(`d:sched:${RUN1}:chan-1:a`)).toStrictEqual([]);
});

test("mode が conversation の通信が失敗しても登録は取り除かない", async () => {
  const { bridge, speakers } = setup({
    defs: [injection("111")],
    replies: {
      POST: [
        () => {
          throw new Error("network");
        },
      ],
    },
  });

  bridge.onEvent(triggered("d:a"));
  await wait();

  expect(speakers.all("d:chan-1")).toStrictEqual(["111"]);
});
