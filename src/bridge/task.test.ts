import { expect, test } from "bun:test";
import type { ServerEvent } from "../server/events.ts";
import { createTaskBridge } from "./task.ts";
import type { TaskRunResult } from "./task.ts";
import { createSender } from "./send.ts";
import type { PlaceLookup } from "../discord/place.ts";
import type { SerialQueue } from "../discord/queue.ts";
import type { TemplateVars } from "../discord/template-vars.ts";
import { createApi } from "../server/api.ts";
import type { Place } from "../settings/resolve.ts";
import type { Settings, TaskDefinition } from "../settings/load.ts";
import { recordingLogger } from "../testing/logger.ts";

// キーごとに処理を繋ぐ直列キュー。scheduler.test.ts と同じ理由で、本物は使わない。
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
type Reply = () => Response;

const definition = (
  values: Partial<TaskDefinition> & { name: string },
): TaskDefinition => ({
  path: `/tasks/${values.name}.md`,
  body: "入力",
  ...values,
});

const tasks = (
  definitions: TaskDefinition[],
  general: Settings["tasks"]["general"] = {
    path: "/tasks/general.md",
    model: "task-model",
    effort: "task-effort",
    body: "task の指示",
  },
): Settings["tasks"] => ({
  general,
  definitions: new Map(definitions.map((d) => [d.name, d])),
});

const idle = (id: string) =>
  ({
    type: "conversation.idle",
    conversation: { id, config: { model: "m", effort: "e" } },
  }) as unknown as ServerEvent;

const runId = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const channelPlace: Place = { kind: "channel", channelId: "555", voice: false };
const threadPlace: Place = {
  kind: "thread",
  threadId: "777",
  parentId: "555",
};

const okLookup = (place: Place) => async (): Promise<PlaceLookup> => ({
  kind: "ok",
  guildId: "guild-1",
  place,
});

function setup(
  options: {
    defs?: TaskDefinition[];
    general?: Settings["tasks"]["general"];
    replies?: Partial<Record<Method, Reply[]>>;
    lookup?: (channelId: string) => Promise<PlaceLookup>;
    templateVars?: TemplateVars;
    // メソッドごとに、応答を返す前に待つ Promise。送信の途中を作るために使う。
    hold?: Partial<Record<Method, Promise<void>>>;
  } = {},
) {
  const calls: Call[] = [];
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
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
      await options.hold?.[method];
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
  const bridge = createTaskBridge({
    api,
    idPrefix: "d",
    guildId: "guild-1",
    tasks: () =>
      options.general === undefined
        ? tasks(options.defs ?? [])
        : tasks(options.defs ?? [], options.general),
    sender,
    lookupPlace: options.lookup ?? okLookup(channelPlace),
    queue: createTestQueue(),
    logger,
    newRunId: () => runId(++runs),
    templateVars: options.templateVars ?? {
      forPlace: async () => ({}),
      forGuild: async () => ({}),
    },
  });
  const settled = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3;) {
      await new Promise((resolve) => setImmediate(resolve));
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };
  return { calls, bridge, lines, settled };
}

const status =
  (code: number): Reply =>
  () =>
    new Response(null, { status: code });

const summary = (calls: Call[]) =>
  calls.map((call) => `${call.method} ${call.path}`);

test("channel で打つと、その channel を届け先にした会話へ PUT、POST の順で送り、DELETE しない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review", model: "own-model" })],
  });

  const result = await bridge.run("review", channelPlace);

  expect(result).toStrictEqual({ kind: "ok" });
  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:task:${runId(1)}:555:review`,
    `POST /conversations/d:task:${runId(1)}:555:review/inputs`,
  ]);
  expect(calls[0]?.body).toStrictEqual({
    config: {
      model: "own-model",
      effort: "task-effort",
      systemPrompt: "task の指示",
    },
  });
  expect(calls[1]?.body).toStrictEqual({ text: "入力" });
});

test("thread で打つと、thread の ID を届け先にした会話へ送る", async () => {
  const lookedUp: string[] = [];
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
    lookup: async (channelId) => {
      lookedUp.push(channelId);
      return okLookup(threadPlace)();
    },
  });

  const result = await bridge.run("review", threadPlace);

  expect(result).toStrictEqual({ kind: "ok" });
  expect(lookedUp).toStrictEqual(["777"]);
  expect(calls[0]?.path).toBe(`/conversations/d:task:${runId(1)}:777:review`);
});

test("定義の本文と general の本文の変数を、打った場所の変数で展開する", async () => {
  const seen: Place[] = [];
  const { calls, bridge } = setup({
    defs: [
      definition({ name: "review", body: "{{discord.channel.name}} を見ろ" }),
    ],
    general: {
      path: "/tasks/general.md",
      model: "m",
      effort: "e",
      body: "ここは {{discord.channel.id}}。",
    },
    lookup: okLookup(threadPlace),
    templateVars: {
      forGuild: async () => {
        throw new Error("task で forGuild は呼ばない。");
      },
      forPlace: async (place) => {
        seen.push(place);
        return {
          "discord.channel.id": "777",
          "discord.channel.name": "dev",
        };
      },
    },
  });

  await bridge.run("review", threadPlace);

  expect(seen).toStrictEqual([threadPlace]);
  expect(calls[0]?.body).toStrictEqual({
    config: { model: "m", effort: "e", systemPrompt: "ここは 777。" },
  });
  expect(calls[1]?.body).toStrictEqual({ text: "dev を見ろ" });
});

test("cache に無い thread で打っても、引いた場所の変数で展開する", async () => {
  // slash の interaction は thread を channel として渡す。lookupPlace は thread と返す。
  expect(threadPlace.kind).toBe("thread");
  const interactionPlace: Place = {
    kind: "channel",
    channelId: threadPlace.threadId,
    voice: false,
  };
  const { calls, bridge } = setup({
    defs: [
      definition({
        name: "review",
        body: "{{discord.channel.type}} {{discord.channel.parent.id}} {{discord.channel.parent.name}}",
      }),
    ],
    general: {
      path: "/tasks/general.md",
      model: "m",
      effort: "e",
      body: "{{discord.channel.type}} {{discord.channel.parent.id}}",
    },
    lookup: okLookup(threadPlace),
    templateVars: {
      forGuild: async () => ({}),
      forPlace: async (place): Promise<Record<string, string>> =>
        place.kind === "thread"
          ? {
              "discord.channel.type": "thread",
              "discord.channel.parent.id": place.parentId ?? "",
              "discord.channel.parent.name": "dev",
            }
          : { "discord.channel.type": "text" },
    },
  });

  const result = await bridge.run("review", interactionPlace);

  expect(result).toStrictEqual({ kind: "ok" });
  expect(calls[0]?.path).toBe(
    `/conversations/d:task:${runId(1)}:${threadPlace.threadId}:review`,
  );
  expect(calls[0]?.body).toStrictEqual({
    config: { model: "m", effort: "e", systemPrompt: "thread 555" },
  });
  expect(calls[1]?.body).toStrictEqual({ text: "thread 555 dev" });
});

test("定義の model・effort・permissionMode は general を上書きし、無ければ general を使う", async () => {
  const { calls, bridge } = setup({
    defs: [
      definition({
        name: "own",
        model: "own-m",
        effort: "own-e",
        permissionMode: "plan",
      }),
      definition({ name: "plain" }),
    ],
    general: {
      path: "/tasks/general.md",
      model: "gm",
      effort: "ge",
      permissionMode: "acceptEdits",
      body: "",
    },
  });

  await bridge.run("own", channelPlace);
  await bridge.run("plain", channelPlace);

  expect(calls[0]?.body).toStrictEqual({
    config: { model: "own-m", effort: "own-e", permissionMode: "plan" },
  });
  expect(calls[2]?.body).toStrictEqual({
    config: { model: "gm", effort: "ge", permissionMode: "acceptEdits" },
  });
});

test("定義が無ければ unknown を返し、何も送らない", async () => {
  const { calls, bridge } = setup();

  expect(await bridge.run("missing", channelPlace)).toStrictEqual({
    kind: "unknown",
  });
  expect(calls.length).toBe(0);
});

test("打った場所が見つからない・送れない・別のギルドなら place を返し、何も送らない", async () => {
  const cases: [PlaceLookup | Error, RegExp][] = [
    [{ kind: "missing" }, /取得できなかった/],
    [{ kind: "unsendable" }, /投稿できない/],
    [
      { kind: "ok", guildId: "other", place: channelPlace },
      /ギルドの場所ではない/,
    ],
    [new Error("Unknown Channel"), /Unknown Channel/],
  ];
  for (const [lookup, reason] of cases) {
    const { calls, bridge, lines } = setup({
      defs: [definition({ name: "review" })],
      lookup: async () => {
        if (lookup instanceof Error) {
          throw lookup;
        }
        return lookup;
      },
    });

    const result = await bridge.run("review", channelPlace);

    expect(result.kind).toBe("place");
    expect((result as { reason: string }).reason).toMatch(reason);
    expect(calls.length).toBe(0);
    expect(lines.filter((log) => log.level === "error").length).toBe(1);
  }
});

test("model と effort を決められなければ config を返し、何も送らない", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
    general: null,
  });

  const result = await bridge.run("review", channelPlace);

  expect(result.kind).toBe("config");
  expect(calls.length).toBe(0);
});

test("PUT が 500 なら send を返し、その ID を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
    replies: { PUT: [status(500)] },
  });

  const result = await bridge.run("review", channelPlace);

  expect(result.kind).toBe("send");
  expect((result as { reason: string }).reason).toMatch(/500/);
  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:task:${runId(1)}:555:review`,
    `DELETE /conversations/d:task:${runId(1)}:555:review`,
  ]);
});

test("POST が 500 なら send を返し、その ID を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
    replies: { POST: [status(500)] },
  });

  const result = await bridge.run("review", channelPlace);

  expect(result.kind).toBe("send");
  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/d:task:${runId(1)}:555:review`,
    `POST /conversations/d:task:${runId(1)}:555:review/inputs`,
    `DELETE /conversations/d:task:${runId(1)}:555:review`,
  ]);
});

test("送信の失敗の応答に会話の ID を含めない", async () => {
  const { bridge } = setup({
    defs: [definition({ name: "review" })],
    replies: { PUT: [status(500)] },
  });

  const result = await bridge.run("review", channelPlace);

  expect(!JSON.stringify(result).includes("d:task:")).toBe(true);
});

test("変数の展開で例外が出たら send を返し、その ID を DELETE する", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
    templateVars: {
      forGuild: async () => ({}),
      forPlace: async () => {
        throw new Error("展開に失敗");
      },
    },
  });

  const result: TaskRunResult = await bridge.run("review", channelPlace);

  expect(result).toStrictEqual({ kind: "send", reason: "展開に失敗" });
  expect(summary(calls)).toStrictEqual([
    `DELETE /conversations/d:task:${runId(1)}:555:review`,
  ]);
});

test("conversation.idle を受けた task の会話を DELETE する", async () => {
  const { calls, bridge, settled } = setup();
  const id = `d:task:${runId(1)}:555:review`;

  bridge.onEvent(idle(id));
  await settled();

  expect(summary(calls)).toStrictEqual([`DELETE /conversations/${id}`]);
});

test("送信が終わる前に idle が届いても、DELETE は送信の完了より後に行う", async () => {
  const id = `d:task:${runId(1)}:555:review`;
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, bridge, settled } = setup({
    defs: [definition({ name: "review" })],
    hold: { POST: hold },
  });

  const running = bridge.run("review", channelPlace);
  for (
    let i = 0;
    i < 100 && !calls.some((call) => call.method === "POST");
    i += 1
  ) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(calls.some((call) => call.method === "POST")).toBe(true);
  bridge.onEvent(idle(id));
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(calls.filter((call) => call.method === "DELETE").length).toBe(0);

  release();
  expect(await running).toStrictEqual({ kind: "ok" });
  await settled();

  expect(summary(calls)).toStrictEqual([
    `PUT /conversations/${id}`,
    `POST /conversations/${id}/inputs`,
    `DELETE /conversations/${id}`,
  ]);
});

test("task 以外の会話の idle では DELETE しない", async () => {
  const { calls, bridge, settled } = setup();

  for (const id of [
    "d:555",
    `d:sched:${runId(1)}:555:daily`,
    `x:task:${runId(1)}:555:review`,
    "d:task:review",
  ]) {
    bridge.onEvent(idle(id));
  }
  await settled();

  expect(calls.length).toBe(0);
});

test("idle 以外のイベントでは DELETE しない", async () => {
  const { calls, bridge, settled } = setup();

  bridge.onEvent({
    type: "message.created",
    conversation: { id: `d:task:${runId(1)}:555:review` },
  } as unknown as ServerEvent);
  await settled();

  expect(calls.length).toBe(0);
});

test("同じ名前を重ねても、別の ID の会話で並行して走る", async () => {
  const { calls, bridge } = setup({
    defs: [definition({ name: "review" })],
  });

  const results = await Promise.all([
    bridge.run("review", channelPlace),
    bridge.run("review", channelPlace),
  ]);

  expect(results).toStrictEqual([{ kind: "ok" }, { kind: "ok" }]);
  const puts = calls.filter((c) => c.method === "PUT").map((c) => c.path);
  expect(puts).toStrictEqual([
    `/conversations/d:task:${runId(1)}:555:review`,
    `/conversations/d:task:${runId(2)}:555:review`,
  ]);
  expect(calls.filter((c) => c.method === "DELETE").length).toBe(0);
});

test("list は名前を辞書順で返し、説明が無い定義では description を省く", () => {
  const { bridge } = setup({
    defs: [
      definition({ name: "b", description: "bの説明" }),
      definition({ name: "a1" }),
      definition({ name: "a" }),
    ],
  });

  expect(bridge.list()).toStrictEqual([
    { name: "a" },
    { name: "a1" },
    { name: "b", description: "bの説明" },
  ]);
});

test("list は定義が無ければ空を返す", () => {
  const { bridge } = setup();

  expect(bridge.list()).toStrictEqual([]);
});
