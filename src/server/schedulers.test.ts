import { expect, test } from "bun:test";
import {
  createSchedulerApi,
  listAllSchedulers,
  syncSchedulers,
} from "./schedulers.ts";
import type { SchedulerApi } from "./schedulers.ts";
import { createApi } from "./api.ts";
import type { SchedulerDefinition } from "../settings/load.ts";
import { recordingLogger } from "../testing/logger.ts";

function def(name: string, schedule = "0 9 * * *"): SchedulerDefinition {
  return {
    name,
    path: `/cfg/schedulers/${name}.md`,
    schedule,
    once: false,
    mode: "conversation",
    channel: "ignored",
    model: "ignored",
    effort: "ignored",
    body: `body-${name}`,
  };
}

function defs(...names: string[]) {
  return new Map(names.map((name) => [name, def(name)]));
}

// 呼び出しを記録する SchedulerApi。existing が server の一覧、overrides で応答を差し替える。
function setup(existing: string[], overrides: Partial<SchedulerApi> = {}) {
  const puts: { id: string; body: unknown }[] = [];
  const removes: string[] = [];
  const api: SchedulerApi = {
    put: async (id, body) => {
      puts.push({ id, body });
      return { status: 201 };
    },
    list: async ({ limit, offset }) => ({
      status: 200,
      items: existing
        .slice(offset, offset + limit)
        .map((id) => ({ id, schedule: "0 9 * * *", once: false })),
    }),
    remove: async (id) => {
      removes.push(id);
      return { status: 204 };
    },
    trigger: async () => ({ status: 204 }),
    ...overrides,
  };
  return { api, puts, removes };
}

test("ファイルの定義を、ID と input・schedule・once だけで put する", async () => {
  const { api, puts } = setup([]);

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs("a"),
  });

  expect(puts).toStrictEqual([
    {
      id: "d:a",
      body: { input: "body-a", schedule: "0 9 * * *", once: false },
    },
  ]);
  expect(result.registered).toBe(1);
  expect(result.errors).toStrictEqual([]);
});

test("description を持つ定義を同期しても、put の body に description を載せない", async () => {
  const { api, puts } = setup([]);

  await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: new Map([["a", { ...def("a"), description: "朝の通知" }]]),
  });

  expect(puts.length).toBe(1);
  expect("description" in (puts[0].body as object)).toBe(false);
});

test("接頭辞を持ちファイルに無い定義だけを remove する", async () => {
  const { api, removes } = setup([
    "d:keep",
    "d:gone",
    "other:x",
    "dev:x",
    "plain",
  ]);

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs("keep"),
  });

  expect(removes).toStrictEqual(["d:gone"]);
  expect(result.removed).toBe(1);
});

test("一覧が複数ページにまたがっても、全件を辿って突き合わせる", async () => {
  const existing = Array.from({ length: 100 }, (_, i) => `d:n${i}`);
  existing.push("d:last");
  const { api, removes } = setup(existing);

  await syncSchedulers({ api, idPrefix: "d", definitions: defs("n0") });

  expect(removes.length).toBe(100);
  expect(removes.includes("d:last")).toBe(true);
  expect(!removes.includes("d:n0")).toBe(true);
});

test("put が 400 を返した定義は errors に載せ、残りの登録と削除は続ける", async () => {
  const { api, removes } = setup(["d:gone"], {
    put: async (id) =>
      id === "d:bad" ? { status: 400, detail: "cron が不正" } : { status: 201 },
  });

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs("bad", "good"),
  });

  expect(result.registered).toBe(1);
  expect(result.errors.length).toBe(1);
  expect(result.errors[0]?.includes("/cfg/schedulers/bad.md")).toBe(true);
  expect(result.errors[0]?.includes("cron が不正")).toBe(true);
  expect(removes).toStrictEqual(["d:gone"]);
});

test("put が detail 無しで 400 を返したら errors の文は句点で終わる", async () => {
  const { api } = setup([], {
    put: async () => ({ status: 400 }),
  });

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs("bad"),
  });

  expect(result.errors).toStrictEqual([
    "/cfg/schedulers/bad.md: server が定義を受け付けなかった (status 400)。",
  ]);
});

test("list が 200 以外なら remove を 1 度も呼ばない", async () => {
  const { api, removes } = setup(["d:gone"], {
    list: async () => ({ status: 500, items: [] }),
  });

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs("a"),
  });

  expect(removes).toStrictEqual([]);
  expect(result.errors.length).toBe(1);
});

test("put が reject したら remove を 1 度も呼ばずに reject する", async () => {
  const { api, removes } = setup(["d:gone"], {
    put: async () => {
      throw new Error("接続できない");
    },
  });

  await expect(
    syncSchedulers({ api, idPrefix: "d", definitions: defs("a") }),
  ).rejects.toThrow(/接続できない/);
  expect(removes).toStrictEqual([]);
});

test("list が reject したら remove を 1 度も呼ばずに reject する", async () => {
  const { api, removes } = setup(["d:gone"], {
    list: async () => {
      throw new Error("打ち切り");
    },
  });

  await expect(
    syncSchedulers({ api, idPrefix: "d", definitions: defs("a") }),
  ).rejects.toThrow(/打ち切り/);
  expect(removes).toStrictEqual([]);
});

test("remove の 404 は errors に載せず、ほかの失敗は載せる", async () => {
  const { api } = setup(["d:a", "d:b"], {
    remove: async (id) => ({ status: id === "d:a" ? 404 : 500 }),
  });

  const result = await syncSchedulers({
    api,
    idPrefix: "d",
    definitions: defs(),
  });

  expect(result.removed).toBe(0);
  expect(result.errors.length).toBe(1);
  expect(result.errors[0]?.includes("d:b")).toBe(true);
});

test("listAllSchedulers は複数ページを辿って集める", async () => {
  const ids = Array.from({ length: 150 }, (_, i) => `d:s${i}`);
  const { api } = setup(ids);

  const result = await listAllSchedulers(api);

  expect(result.status).toBe(200);
  expect(result.items.map((item) => item.id)).toStrictEqual(ids);
});

test("listAllSchedulers は 2 ページ目が 500 ならその status で打ち切る", async () => {
  const { api } = setup([], {
    list: async ({ offset }) =>
      offset === 0
        ? {
            status: 200,
            items: Array.from({ length: 100 }, (_, i) => ({
              id: `d:s${i}`,
              schedule: "0 9 * * *",
              once: false,
            })),
          }
        : { status: 500, items: [] },
  });

  const result = await listAllSchedulers(api);

  expect(result).toStrictEqual({ status: 500, items: [] });
});

// 偽の fetch を通す createSchedulerApi。呼び出しは calls に残す。
function fakeServer(respond: (method: string, url: URL) => Response) {
  const calls: { method: string; url: URL }[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input as Request, init);
    const url = new URL(request.url);
    calls.push({ method: request.method, url });
    return respond(request.method, url);
  }) as typeof fetch;
  const logger = recordingLogger("DEBUG");
  const { lines, linesOf } = logger;
  const api = createSchedulerApi(
    createApi("http://server.test", { fetch: fetchFn }),
    { logger },
  );
  return { api, calls, lines, linesOf };
}

test("createSchedulerApi.list は limit と offset を query に載せ、input を載せない", async () => {
  const { api, calls } = fakeServer(() =>
    Response.json({
      items: [
        { id: "d:a", input: "秘密の本文", schedule: "0 9 * * *", once: true },
      ],
      limit: 100,
      offset: 0,
      count: 1,
    }),
  );

  const result = await api.list({ limit: 100, offset: 200 });

  expect(calls[0]?.method).toBe("GET");
  expect(calls[0]?.url.pathname).toBe("/schedulers");
  expect(calls[0]?.url.searchParams.get("limit")).toBe("100");
  expect(calls[0]?.url.searchParams.get("offset")).toBe("200");
  expect(result).toStrictEqual({
    status: 200,
    items: [{ id: "d:a", schedule: "0 9 * * *", once: true }],
  });
});

test("createSchedulerApi.list は 200 以外なら items を空にする", async () => {
  const { api } = fakeServer(() => new Response(null, { status: 500 }));

  expect(await api.list({ limit: 100, offset: 0 })).toStrictEqual({
    status: 500,
    items: [],
  });
});

test("createSchedulerApi.list は 200 の本文が JSON でなければ、本文の断片を含まない例外で reject する", async () => {
  const { api } = fakeServer(
    () => new Response("SECRET-SCHEDULER-INPUT", { status: 200 }),
  );

  const error = await api.list({ limit: 100, offset: 0 }).then(
    () => expect.unreachable(),
    (e: unknown) => e,
  );

  expect(error instanceof Error).toBe(true);
  if (!(error instanceof Error)) {
    expect.unreachable();
  }
  expect(error.message).toBe(
    "定期実行の一覧の応答を JSON として読めなかった。",
  );
  expect(!(error.stack ?? "").includes("SECRET")).toBe(true);
  expect(error.cause).toBe(undefined);
});

test("createSchedulerApi.list は JSON を読めなかった理由を DEBUG の行にだけ載せる", async () => {
  const { api, lines, linesOf } = fakeServer(
    () => new Response("SECRET-SCHEDULER-INPUT", { status: 200 }),
  );

  await expect(api.list({ limit: 100, offset: 0 })).rejects.toThrow();

  const debugLogs = linesOf("debug");
  expect(debugLogs.length).toBe(1);
  expect((debugLogs[0]?.context.err as Error).message).toBeTruthy();
  expect(lines.every((log) => log.level === "debug")).toBe(true);
});

test("createSchedulerApi.list は本文の読み取り中の失敗を元の例外のまま reject する", async () => {
  const failure = new TypeError("terminated");
  const { api, lines } = fakeServer(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(failure);
          },
        }),
        { status: 200 },
      ),
  );

  const error = await api.list({ limit: 100, offset: 0 }).then(
    () => expect.unreachable(),
    (e: unknown) => e,
  );

  expect(error).toBe(failure);

  expect(lines.length).toBe(0);
});

const putBody = { input: "本文", schedule: "0 9 * * *", once: false };

test("createSchedulerApi.put は 200 と 201 を、detail を付けずに status だけで返す", async () => {
  for (const status of [200, 201]) {
    const { api, calls } = fakeServer(() =>
      Response.json({ detail: "x", title: "y" }, { status }),
    );

    const result = await api.put("d:a", putBody);

    expect(result).toStrictEqual({ status });
    expect(calls[0]?.method).toBe("PUT");
    expect(decodeURIComponent(calls[0]?.url.pathname ?? "")).toBe(
      "/schedulers/d:a",
    );
  }
});

test("createSchedulerApi.put は失敗の応答の detail を返し、無ければ title を使う", async () => {
  const withDetail = fakeServer(() =>
    Response.json({ title: "bad", detail: "why" }, { status: 400 }),
  );
  expect(await withDetail.api.put("d:a", putBody)).toStrictEqual({
    status: 400,
    detail: "why",
  });

  const withTitle = fakeServer(() =>
    Response.json({ title: "gone" }, { status: 404 }),
  );
  expect(await withTitle.api.put("d:a", putBody)).toStrictEqual({
    status: 404,
    detail: "gone",
  });
});

test("createSchedulerApi.put は本文が JSON でなくても、detail や title が文字列でなくても status だけを返す", async () => {
  const notJson = fakeServer(() => new Response("oops", { status: 500 }));
  expect(await notJson.api.put("d:a", putBody)).toStrictEqual({ status: 500 });

  const notStrings = fakeServer(() =>
    Response.json({ detail: 1, title: 2 }, { status: 400 }),
  );
  expect(await notStrings.api.put("d:a", putBody)).toStrictEqual({
    status: 400,
  });
});

test("createSchedulerApi.trigger は POST /schedulers/<id>/trigger を呼び、status を返す", async () => {
  const { api, calls } = fakeServer(() => new Response(null, { status: 204 }));

  const result = await api.trigger("d:a");

  expect(calls[0]?.method).toBe("POST");
  expect(decodeURIComponent(calls[0]?.url.pathname ?? "")).toBe(
    "/schedulers/d:a/trigger",
  );
  expect(result).toStrictEqual({ status: 204 });
});
