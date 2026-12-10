import assert from "node:assert/strict";
import { test } from "node:test";
import { createApi } from "../server/api.ts";
import type { Settings } from "../settings/load.ts";
import { collectingLogger } from "../testing/logs.ts";
import { syncExternalConversations } from "./external.ts";

function conversations(
  externals: Record<string, { model?: string; body?: string }>,
): Settings["conversations"] {
  return {
    general: { path: "/g.md", model: "gm", effort: "ge", body: "共通" },
    channels: new Map(),
    threads: new Map(),
    vc: null,
    externals: new Map(
      Object.entries(externals).map(([id, v]) => [
        id,
        { id, path: `/${id}.md`, body: v.body ?? "", model: v.model },
      ]),
    ),
  };
}

type Put = { id: string; body: unknown };

// status は id ごとに返す応答を決める。"throw" なら通信の失敗にする。
function fakeApi(responses: Record<string, number | "throw">) {
  const puts: Put[] = [];
  const fetchFn = (async (
    input: Request | string | URL,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    const id = decodeURIComponent(
      new URL(request.url).pathname.split("/").pop() ?? "",
    );
    puts.push({ id, body: await request.json() });
    const status = responses[id] ?? 200;
    if (status === "throw") {
      throw new TypeError("fetch failed");
    }
    return new Response(JSON.stringify({ detail: "理由" }), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { api: createApi("http://server.test", { fetch: fetchFn }), puts };
}

test("全件を PUT し、guild の変数で system prompt を置き換える", async () => {
  const { logger } = collectingLogger("DEBUG");
  const { api, puts } = fakeApi({});
  const c = conversations({
    a: { body: "{{discord.guild.name}}" },
    b: { model: "bm" },
  });

  const result = await syncExternalConversations({
    api,
    conversations: c,
    templateVars: async () => ({ "discord.guild.name": "G" }),
    logger,
  });

  assert.deepEqual(result, { put: 2, errors: [] });
  assert.deepEqual(puts, [
    {
      id: "a",
      body: {
        config: { model: "gm", effort: "ge", systemPrompt: "共通\n\nG" },
      },
    },
    {
      id: "b",
      body: { config: { model: "bm", effort: "ge", systemPrompt: "共通" } },
    },
  ]);
});

test("1 件が失敗しても残りを打ち、errors に積む", async () => {
  const { logger } = collectingLogger("DEBUG");
  const { api, puts } = fakeApi({ a: 400, b: "throw" });

  const result = await syncExternalConversations({
    api,
    conversations: conversations({ a: {}, b: {}, c: {} }),
    templateVars: async () => ({}),
    logger,
  });

  assert.equal(puts.length, 3);
  assert.equal(result.put, 1);
  assert.deepEqual(result.errors, [
    "会話 a の設定を送れなかった: server が 400 を返した。理由",
    "会話 b の設定を送れなかった: fetch failed",
  ]);
});

test("external が無ければ何も打たない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const { api, puts } = fakeApi({});

  const result = await syncExternalConversations({
    api,
    conversations: conversations({}),
    templateVars: async () => {
      throw new Error("呼ばれない");
    },
    logger,
  });

  assert.deepEqual(result, { put: 0, errors: [] });
  assert.equal(puts.length, 0);
});
