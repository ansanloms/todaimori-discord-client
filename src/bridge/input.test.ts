import assert from "node:assert/strict";
import { test } from "node:test";
import { createInputBridge } from "./input.ts";
import { createSender } from "./send.ts";
import type { Notice } from "../discord/notice.ts";
import type { IncomingMessage } from "../discord/messages.ts";
import { createApi } from "../server/api.ts";
import type { Settings } from "../settings/load.ts";
import type { Place } from "../settings/resolve.ts";
import { collectingLogger } from "../testing/logs.ts";

type Call = { method: string; path: string; body: unknown };

const conversations: Settings["conversations"] = {
  general: {
    path: "/general.md",
    model: "m",
    effort: "e",
    trigger: "all",
    body: "",
  },
  channels: new Map([
    ["chan-m", { path: "/m.md", trigger: "mention", body: "" }],
  ]),
  threads: new Map(),
  vc: null,
};

type Reply = (signal?: AbortSignal) => Promise<Response>;

// signal が abort されるまで応答しない。abort で reject する。
const hang: Reply = (signal) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

// 応答を方法ごとに差し替えられる fetch。POST は /stop を STOP、それ以外 (/inputs) を POST として分ける。
// 呼び出しは calls に残す。
function setup(
  replies: Partial<Record<"PUT" | "POST" | "DELETE" | "STOP", Reply[]>> = {},
  conv: Settings["conversations"] = conversations,
  requestTimeoutMs?: number,
  attachmentFetch?: typeof fetch,
  templateVars: (
    place: Place,
  ) => Promise<Record<string, string>> = async () => ({}),
) {
  let current = conv;
  const calls: Call[] = [];
  const inputs: { text: string; correlationId?: string }[] = [];
  const rawBodies: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const { logger, lines, logs } = collectingLogger("DEBUG");
  const notices: { id: string; notice: Notice }[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    const method = request.method;
    const text = await request.text();
    rawBodies.push(text);
    signals.push(init?.signal ?? undefined);
    const path = new URL(request.url).pathname;
    const parsed = text === "" ? undefined : JSON.parse(text);
    if (method === "POST" && path.endsWith("/inputs")) {
      inputs.push(parsed);
    }
    // correlationId は宛先の試験でだけ見る。ほかの試験の body 比較には載せない。
    const { correlationId: _omit, ...rest } = parsed ?? {};
    calls.push({
      method,
      path,
      body: parsed === undefined ? undefined : rest,
    });
    const key =
      method === "POST" && new URL(request.url).pathname.endsWith("/stop")
        ? "STOP"
        : (method as "PUT" | "POST" | "DELETE");
    const reply = replies[key]?.shift();
    const status = { PUT: 201, POST: 202, DELETE: 204, STOP: 204 }[key];
    return reply
      ? reply(init?.signal ?? undefined)
      : new Response(null, { status });
  }) as typeof fetch;
  const api = createApi("http://server.test", { fetch: fetchFn });
  const sender = createSender({ api, logger, requestTimeoutMs });
  // src/bridge/ は src/discord/ を値で import できないので、Map で代用する。
  const map = new Map<string, { conversationId: string; userId: string }>();
  let nextId = 0;
  const speakers = {
    register: (conversationId: string, userId: string) => {
      const correlationId = `c${nextId++}`;
      map.set(correlationId, { conversationId, userId });
      return correlationId;
    },
    cancel: (correlationId: string) => void map.delete(correlationId),
    // 登録中の宛先を、登録順に返す。
    all: (conversationId: string) =>
      [...map.values()]
        .filter((entry) => entry.conversationId === conversationId)
        .map((entry) => entry.userId),
    // 他の会話の分を直接足す。
    add: (conversationId: string, userId: string) =>
      speakers.register(conversationId, userId),
  };
  const bridge = createInputBridge({
    api,
    idPrefix: "d",
    conversations: () => current,
    logger,
    requestTimeoutMs,
    fetch: attachmentFetch,
    templateVars,
    sender,
    speakers,
    notify: (id, notice) => {
      notices.push({ id, notice });
    },
  });
  const setConversations = (next: Settings["conversations"]) => {
    current = next;
  };
  return {
    calls,
    inputs,
    rawBodies,
    signals,
    bridge,
    lines,
    logs,
    notices,
    speakers,
    setConversations,
  };
}

const message = (values: Partial<IncomingMessage> = {}): IncomingMessage => ({
  place: { kind: "channel", channelId: "chan-1", voice: false },
  messageId: "msg-1",
  authorId: "user-1",
  text: "こんにちは",
  mentioned: false,
  attachments: [],
  ...values,
});

test("mention で mention 無しなら何も打たない", async () => {
  const { calls, bridge } = setup();

  await bridge.send(
    message({ place: { kind: "channel", channelId: "chan-m", voice: false } }),
  );

  assert.equal(calls.length, 0);
});

test("mention で mention 無しなら、DEBUG の行を 1 つ出し、trigger と settings_source を持つ", async () => {
  const { bridge, logs } = setup();

  await bridge.send(
    message({ place: { kind: "channel", channelId: "chan-m", voice: false } }),
  );

  const lines = logs().filter(
    (l) => l.body === "mention が無いので送らなかった。",
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].severityText, "DEBUG");
  assert.equal(lines[0].attributes["todaimori.conversation.id"], "d:chan-m");
  assert.equal(lines[0].attributes["todaimori.discord.message.id"], "msg-1");
  assert.equal(
    lines[0].attributes["todaimori.conversation.trigger"],
    "mention",
  );
  assert.equal(
    lines[0].attributes["todaimori.conversation.settings_source"],
    "individual",
  );
  assert.equal(lines[0].attributes["todaimori.message.text_length"], 5);
});

test("「入力を送る。」の INFO の行に trigger と settings_source が載り、PUT の config に source を載せない", async () => {
  const { bridge, logs, rawBodies } = setup();

  await bridge.send(message());

  const info = logs().find(
    (l) => l.severityText === "INFO" && l.body === "入力を送る。",
  );
  assert.equal(info?.attributes["todaimori.conversation.trigger"], "all");
  assert.equal(
    info?.attributes["todaimori.conversation.settings_source"],
    "general",
  );
  const put = JSON.parse(rawBodies[0]) as { config: object };
  assert.deepEqual(Object.keys(put), ["config"]);
  assert.deepEqual(Object.keys(put.config).sort(), ["effort", "model"]);
});

test("systemPrompt が在る PUT の config の key は model・effort・systemPrompt だけである", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    general: { ...conversations.general, body: "source を扱う指示" },
  };
  const { bridge, rawBodies } = setup({}, conv);

  await bridge.send(message());

  const put = JSON.parse(rawBodies[0]) as { config: object };
  assert.deepEqual(Object.keys(put), ["config"]);
  assert.deepEqual(Object.keys(put.config).sort(), [
    "effort",
    "model",
    "systemPrompt",
  ]);
});

test("mention で mention 有りなら打つ", async () => {
  const { calls, bridge } = setup();

  await bridge.send(
    message({
      place: { kind: "channel", channelId: "chan-m", voice: false },
      mentioned: true,
    }),
  );

  assert.equal(calls.length, 2);
});

test("all なら mention 無しでも PUT の後に POST を打ち、パスと body は仕様どおり", async () => {
  const { calls, bridge } = setup();

  await bridge.send(message());

  assert.deepEqual(calls, [
    {
      method: "PUT",
      path: "/conversations/d:chan-1",
      body: { config: { model: "m", effort: "e" } },
    },
    {
      method: "POST",
      path: "/conversations/d:chan-1/inputs",
      body: { text: "こんにちは" },
    },
  ]);
});

test("thread の会話 ID は threadId を使う", async () => {
  const { calls, bridge } = setup();

  await bridge.send(
    message({ place: { kind: "thread", threadId: "th-1", parentId: "p" } }),
  );

  assert.equal(calls[0]?.path, "/conversations/d:th-1");
});

test("systemPrompt があれば config に載せ、trigger は送らない", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    general: { ...conversations.general, body: "指示" },
  };
  const { calls, bridge } = setup({}, conv);

  await bridge.send(message());

  assert.deepEqual(calls[0]?.body, {
    config: { model: "m", effort: "e", systemPrompt: "指示" },
  });
});

test("systemPrompt が無ければ、送る body の文字列にも systemPrompt を含めない", async () => {
  const { rawBodies, bridge } = setup();

  await bridge.send(message());

  assert.equal(rawBodies.length, 2);
  for (const raw of rawBodies) {
    assert.equal(raw.includes("systemPrompt"), false, raw);
  }
});

test("PUT と POST の要求に signal が渡る", async () => {
  const { signals, bridge } = setup();

  await bridge.send(message());

  assert.equal(signals.length, 2);
  assert.ok(signals.every((s) => s instanceof AbortSignal));
});

test("PUT が応答しなくても、打ち切り時間の後に error を出して解決し、POST は打たない", async () => {
  const { calls, bridge, logs } = setup({ PUT: [hang] }, conversations, 20);

  await bridge.send(message());

  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT"],
  );
  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.body, "server への送信に失敗した。");
});

test("POST が応答しなくても打ち切って解決する", async () => {
  const { calls, bridge, logs } = setup({ POST: [hang] }, conversations, 20);

  await bridge.send(message());

  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT", "POST"],
  );
  assert.equal(logs().filter((l) => l.severityText === "ERROR").length, 1);
});

test("1 件目の PUT が打ち切られても 2 件目が送られる", async () => {
  const { calls, bridge } = setup({ PUT: [hang] }, conversations, 20);

  const first = bridge.send(message({ text: "1" }));
  const second = bridge.send(message({ text: "2" }));
  await Promise.all([first, second]);

  assert.deepEqual(
    calls.map((c) => c.body),
    [
      { config: { model: "m", effort: "e" } },
      { config: { model: "m", effort: "e" } },
      { text: "2" },
    ],
  );
});

test("空の本文は送らず、info に出す", async () => {
  const { calls, bridge, logs } = setup();

  await bridge.send(message({ text: "" }));

  assert.equal(calls.length, 0);
  assert.equal(logs().filter((l) => l.severityText === "INFO").length, 1);
});

test("PUT が失敗したら POST を打たず、status と detail を error に出す", async () => {
  const { calls, bridge, logs } = setup({
    PUT: [
      async () =>
        Response.json(
          { type: "t", title: "t", status: 400, detail: "不正" },
          { status: 400 },
        ),
    ],
  });

  await bridge.send(message());

  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT"],
  );
  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["http.response.status_code"], 400);
  assert.equal(errors[0]?.attributes["todaimori.failure.detail"], "不正");
});

test("失敗の応答に detail が無く title だけあれば、title を detail として error に出す", async () => {
  const { bridge, logs } = setup({
    PUT: [
      async () =>
        Response.json(
          { type: "t", title: "題名", status: 400 },
          { status: 400 },
        ),
    ],
  });

  await bridge.send(message());

  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["todaimori.failure.detail"], "題名");
});

test("失敗の本文が JSON でなくても落ちず、error に出す", async () => {
  const { bridge, logs } = setup({
    POST: [async () => new Response("<html>", { status: 503 })],
  });

  await bridge.send(message());

  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["http.response.status_code"], 503);
});

test("PUT が失敗したら、見出しと原因を付けて 1 回通知する", async () => {
  const { bridge, notices } = setup({
    PUT: [
      async () =>
        Response.json(
          { type: "t", title: "t", status: 400, detail: "不正" },
          { status: 400 },
        ),
    ],
  });

  await bridge.send(message());

  assert.deepEqual(notices, [
    {
      id: "d:chan-1",
      notice: {
        kind: "failure",
        heading: "server へ送れなかった。",
        cause: "server が 400 を返した。不正",
      },
    },
  ]);
});

test("失敗の本文が JSON でなければ、原因は status だけになる", async () => {
  const { bridge, notices } = setup({
    POST: [async () => new Response("<html>", { status: 503 })],
  });

  await bridge.send(message());

  assert.equal(notices.length, 1);
  assert.deepEqual(
    notices[0]?.notice.kind === "failure" && notices[0].notice.cause,
    "server が 503 を返した。",
  );
});

test("打ち切りなら、例外の文を原因にして通知する", async () => {
  const { bridge, notices } = setup({ PUT: [hang] }, conversations, 20);

  await bridge.send(message());

  assert.equal(notices.length, 1);
  const notice = notices[0]?.notice;
  assert.equal(notice?.kind, "failure");
  assert.ok(notice?.kind === "failure" && (notice.cause ?? "") !== "");
});

test("送信が成功したら通知しない", async () => {
  const { bridge, notices } = setup();

  await bridge.send(message());

  assert.deepEqual(notices, []);
});

test("落とした添付の一部があれば、落とした分だけの添付の通知が 1 回出る", async () => {
  const { bridge, notices } = setup({}, conversations, undefined, pdfFetch);

  await bridge.send(
    message({
      attachments: [
        pdfAttachment("a.pdf"),
        {
          name: "m.mp4",
          contentType: "video/mp4",
          size: 1,
          url: "https://x/m",
        },
      ],
    }),
  );

  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.id, "d:chan-1");
  assert.deepEqual(notices[0]?.notice, {
    kind: "dropped",
    files: [
      {
        name: "m.mp4",
        contentType: "video/mp4",
        size: 1,
        reason: "対応していない種別",
      },
    ],
  });
});

test("全部の添付が落ちても添付の通知が出て、送信の成功では失敗の通知は出ない", async () => {
  const { bridge, notices } = setup();

  await bridge.send(
    message({
      text: "",
      attachments: [
        {
          name: "m.mp4",
          contentType: "video/mp4",
          size: 1,
          url: "https://x/m",
        },
      ],
    }),
  );

  assert.deepEqual(
    notices.map((n) => n.notice.kind),
    ["dropped"],
  );
});

test("添付が全部落ち、送信も失敗したら、添付の通知と失敗の通知が別に出る", async () => {
  const { bridge, notices } = setup({
    POST: [async () => new Response(null, { status: 500 })],
  });

  await bridge.send(
    message({
      attachments: [
        {
          name: "m.mp4",
          contentType: "video/mp4",
          size: 1,
          url: "https://x/m",
        },
      ],
    }),
  );

  assert.deepEqual(
    notices.map((n) => n.notice.kind),
    ["dropped", "failure"],
  );
});

test("2 件を続けて渡しても、1 件目の POST の後に 2 件目の PUT が出る", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, bridge } = setup({
    POST: [
      async () => {
        await gate;
        return new Response(null, { status: 202 });
      },
    ],
  });

  const first = bridge.send(message({ messageId: "a", text: "1" }));
  const second = bridge.send(message({ messageId: "b", text: "2" }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  release();
  await Promise.all([first, second]);

  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT", "POST", "PUT", "POST"],
  );
  assert.deepEqual(
    calls.map((c) => c.body),
    [
      { config: { model: "m", effort: "e" } },
      { text: "1" },
      { config: { model: "m", effort: "e" } },
      { text: "2" },
    ],
  );
});

test("1 件目が失敗しても 2 件目が送られる", async () => {
  const { calls, bridge } = setup({
    PUT: [
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  });

  await bridge.send(message({ text: "1" }));
  await bridge.send(message({ text: "2" }));

  // 1 件目は PUT で失敗し (記録は残る)、2 件目は PUT と POST が通る。
  assert.deepEqual(
    calls.map((c) => c.body),
    [
      { config: { model: "m", effort: "e" } },
      { config: { model: "m", effort: "e" } },
      { text: "2" },
    ],
  );
});

test("本文と system_prompt は DEBUG だけに載り、INFO 以上は text_length だけを持つ", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    general: { ...conversations.general, body: "秘密の指示" },
  };
  const { bridge, logs } = setup(
    { PUT: [async () => new Response("本文を含む失敗", { status: 500 })] },
    conv,
  );

  await bridge.send(message({ text: "秘密の本文" }));

  for (const entry of logs()) {
    const line = JSON.stringify(entry);
    if (entry.severityText === "DEBUG") {
      continue;
    }
    assert.equal(line.includes("秘密の本文"), false, line);
    assert.equal(line.includes("秘密の指示"), false, line);
  }
  const info = logs().find((l) => l.severityText === "INFO");
  assert.equal(info?.attributes["todaimori.message.text_length"], 5);
  assert.ok(
    logs().some(
      (l) =>
        l.severityText === "DEBUG" &&
        l.attributes["todaimori.message.text"] === "秘密の本文",
    ),
  );
});

test("設定を途中で替えると、次の発言はその設定で PUT される", async () => {
  const { calls, bridge, setConversations } = setup();

  await bridge.send(message());
  setConversations({
    ...conversations,
    general: { ...conversations.general, model: "m2", effort: "e2" },
  });
  await bridge.send(message());

  const puts = calls.filter((c) => c.method === "PUT");
  assert.deepEqual(puts[0]?.body, { config: { model: "m", effort: "e" } });
  assert.deepEqual(puts[1]?.body, { config: { model: "m2", effort: "e2" } });
});

const failure = (status: number, detail?: string): Reply => {
  return async () =>
    Response.json({ type: "t", title: "t", status, detail }, { status });
};

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const channelPlace = {
  kind: "channel",
  channelId: "chan-1",
  voice: false,
} as const;

test("reset: POST /stop、DELETE、PUT の順に打ち、done (existed) を返す", async () => {
  const { calls, bridge, logs } = setup();

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "done", existed: true });
  assert.deepEqual(calls, [
    { method: "POST", path: "/conversations/d:chan-1/stop", body: undefined },
    { method: "DELETE", path: "/conversations/d:chan-1", body: undefined },
    {
      method: "PUT",
      path: "/conversations/d:chan-1",
      body: { config: { model: "m", effort: "e" } },
    },
  ]);
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 0);
  assert.equal(logs().filter((l) => l.severityText === "ERROR").length, 0);
});

test("reset: stop が 404 なら warn を出さず DELETE へ進む", async () => {
  const { calls, bridge, logs } = setup({ STOP: [failure(404)] });

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "done", existed: true });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE", "PUT"],
  );
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 0);
});

test("reset: stop が 500 でも DELETE へ進み、warn を 1 行出す", async () => {
  const { calls, bridge, logs } = setup({ STOP: [failure(500, "壊れた")] });

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "done", existed: true });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE", "PUT"],
  );
  const warns = logs().filter((l) => l.severityText === "WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0]?.attributes["http.response.status_code"], 500);
});

test("reset: stop が応答しなくても DELETE へ進み、warn を 1 行出す", async () => {
  const { calls, bridge, logs } = setup({ STOP: [hang] }, conversations, 20);

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "done", existed: true });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE", "PUT"],
  );
  assert.equal(logs().filter((l) => l.severityText === "WARN").length, 1);
});

test("reset: DELETE が 404 でも PUT へ進み、existed は false", async () => {
  const { calls, bridge, logs } = setup({ DELETE: [failure(404)] });

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "done", existed: false });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE", "PUT"],
  );
  assert.equal(logs().filter((l) => l.severityText === "ERROR").length, 0);
});

test("reset: DELETE が 500 なら PUT を打たず delete-failed を返し、detail を error に出す", async () => {
  const { calls, bridge, logs } = setup({ DELETE: [failure(500, "削除不能")] });

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "delete-failed", status: 500 });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE"],
  );
  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["http.response.status_code"], 500);
  assert.equal(errors[0]?.attributes["todaimori.failure.detail"], "削除不能");
});

test("reset: DELETE が応答しなければ status 無しの delete-failed", async () => {
  const { calls, bridge, logs } = setup({ DELETE: [hang] }, conversations, 20);

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "delete-failed" });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE"],
  );
  assert.equal(logs().filter((l) => l.severityText === "ERROR").length, 1);
});

test("reset: DELETE の後に PUT が 500 なら recreate-failed", async () => {
  const { bridge, logs } = setup({ PUT: [failure(500, "作れない")] });

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, {
    kind: "recreate-failed",
    existed: true,
    status: 500,
  });
  const errors = logs().filter((l) => l.severityText === "ERROR");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.attributes["todaimori.failure.detail"], "作れない");
});

test("reset: PUT が応答しなければ status 無しの recreate-failed", async () => {
  const { bridge } = setup({ PUT: [hang] }, conversations, 20);

  const outcome = await bridge.reset(channelPlace);

  assert.deepEqual(outcome, { kind: "recreate-failed", existed: true });
});

test("reset: thread は threadId のパスを使い、親 channel の thread 用の設定を載せる", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    threads: new Map([["p", { path: "/t.md", body: "thread 用の指示" }]]),
  };
  const { calls, bridge } = setup({}, conv);

  await bridge.reset({ kind: "thread", threadId: "th-1", parentId: "p" });

  assert.deepEqual(
    calls.map((c) => c.path),
    [
      "/conversations/d:th-1/stop",
      "/conversations/d:th-1",
      "/conversations/d:th-1",
    ],
  );
  assert.deepEqual(calls[2]?.body, {
    config: { model: "m", effort: "e", systemPrompt: "thread 用の指示" },
  });
});

test("reset: 先の発言の POST を止めている間に呼ぶと、reset は発言の後に出る", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, bridge } = setup({
    POST: [
      async () => {
        await gate;
        return new Response(null, { status: 202 });
      },
    ],
  });

  const sent = bridge.send(message());
  const resetting = bridge.reset(channelPlace);
  await tick();
  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT", "POST"],
  );
  release();
  await Promise.all([sent, resetting]);

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "PUT /conversations/d:chan-1",
      "POST /conversations/d:chan-1/inputs",
      "POST /conversations/d:chan-1/stop",
      "DELETE /conversations/d:chan-1",
      "PUT /conversations/d:chan-1",
    ],
  );
});

test("reset: DELETE を止めている間に発言を送ると、発言は reset の PUT の後に出る", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, bridge } = setup({
    DELETE: [
      async () => {
        await gate;
        return new Response(null, { status: 204 });
      },
    ],
  });

  const resetting = bridge.reset(channelPlace);
  const sent = bridge.send(message());
  await tick();
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE"],
  );
  release();
  await Promise.all([resetting, sent]);

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "POST /conversations/d:chan-1/stop",
      "DELETE /conversations/d:chan-1",
      "PUT /conversations/d:chan-1",
      "PUT /conversations/d:chan-1",
      "POST /conversations/d:chan-1/inputs",
    ],
  );
});

test("reset が失敗しても、次の発言は送られる", async () => {
  const { calls, bridge } = setup({ DELETE: [failure(500)] });

  const outcome = await bridge.reset(channelPlace);
  await bridge.send(message());

  assert.equal(outcome.kind, "delete-failed");
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "DELETE", "PUT", "POST"],
  );
});

const pdfAttachment = (name: string, url = `https://cdn.test/${name}`) => ({
  name,
  contentType: "application/pdf",
  size: 3,
  url,
});

const pdfFetch = (async () =>
  new Response(new TextEncoder().encode("%PDF-"), {
    status: 200,
  })) as typeof fetch;

test("添付ありの発言は POST の body に files を載せ、添付 0 件なら files の key を持たない", async () => {
  const withFiles = setup({}, conversations, undefined, pdfFetch);
  await withFiles.bridge.send(
    message({ attachments: [pdfAttachment("a.pdf")] }),
  );
  const without = setup();
  await without.bridge.send(message());

  assert.deepEqual(withFiles.calls[1]?.body, {
    text: "こんにちは",
    files: [{ mediaType: "application/pdf", data: "JVBERi0=" }],
  });
  assert.equal(without.rawBodies[1]?.includes("files"), false);
  const info = withFiles.logs().find((l) => l.severityText === "INFO");
  assert.equal(info?.attributes["todaimori.discord.attachment.sent_count"], 1);
  assert.equal(
    info?.attributes["todaimori.discord.attachment.dropped_count"],
    0,
  );
});

test("本文が空で添付ありなら、定型文を本文にして送る", async () => {
  const { calls, bridge } = setup({}, conversations, undefined, pdfFetch);

  await bridge.send(
    message({ text: "", attachments: [pdfAttachment("a.pdf")] }),
  );

  assert.deepEqual(calls[1]?.body, {
    text: "(本文なし。添付ファイルだけの発言。)",
    files: [{ mediaType: "application/pdf", data: "JVBERi0=" }],
  });
});

test("落とした添付があると、注記が本文の末尾に付き、warn が 1 件ずつ出る", async () => {
  const { calls, bridge, logs } = setup({}, conversations, undefined, pdfFetch);

  await bridge.send(
    message({
      attachments: [
        {
          name: "m.mp4",
          contentType: "video/mp4",
          size: 1,
          url: "https://x/m",
        },
        { name: "z", contentType: null, size: 2, url: "https://x/z" },
      ],
    }),
  );

  assert.deepEqual(calls[1]?.body, {
    text: [
      "こんにちは",
      "",
      "[次の添付ファイルは送れなかった]",
      "- m.mp4 (video/mp4): 対応していない種別",
      "- z (種別不明): 対応していない種別",
    ].join("\n"),
  });
  const warns = logs().filter((l) => l.severityText === "WARN");
  assert.equal(warns.length, 2);
  assert.equal(
    warns[0]?.attributes["todaimori.discord.attachment.drop_reason"],
    "対応していない種別",
  );
  assert.equal(JSON.stringify(warns).includes("m.mp4"), false);
});

test("落とした添付だけで本文が空の発言も、定型文と注記で送る", async () => {
  const { calls, bridge } = setup();

  await bridge.send(
    message({
      text: "",
      attachments: [
        {
          name: "m.mp4",
          contentType: "video/mp4",
          size: 1,
          url: "https://x/m",
        },
      ],
    }),
  );

  assert.deepEqual(calls[1]?.body, {
    text: "(本文なし。添付ファイルだけの発言。)\n\n[次の添付ファイルは送れなかった]\n- m.mp4 (video/mp4): 対応していない種別",
  });
});

test("添付の取得に時間が掛かる発言を、後の発言が追い越さない", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slowFetch = (async () => {
    await gate;
    return new Response(new TextEncoder().encode("%PDF-"), { status: 200 });
  }) as typeof fetch;
  const { calls, bridge } = setup({}, conversations, undefined, slowFetch);

  const first = bridge.send(
    message({ messageId: "a", text: "1", attachments: [pdfAttachment("a")] }),
  );
  const second = bridge.send(message({ messageId: "b", text: "2" }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 0);
  release();
  await Promise.all([first, second]);

  assert.deepEqual(
    calls.filter((c) => c.method === "POST").map((c) => (c.body as any).text),
    ["1", "2"],
  );
});

test("systemPrompt のテンプレート変数を置き換えて PUT する", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    general: {
      ...conversations.general,
      body: "ここは {{discord.channel.id}}。{{unknown}} はそのまま。",
    },
  };
  const places: Place[] = [];
  const { calls, bridge } = setup({}, conv, undefined, undefined, async (p) => {
    places.push(p);
    return { "discord.channel.id": "chan-1" };
  });

  await bridge.send(message());

  assert.deepEqual(places, [
    { kind: "channel", channelId: "chan-1", voice: false },
  ]);
  assert.deepEqual(calls[0]?.body, {
    config: {
      model: "m",
      effort: "e",
      systemPrompt: "ここは chan-1。{{unknown}} はそのまま。",
    },
  });
});

test("reset: systemPrompt のテンプレート変数を置き換えて PUT する", async () => {
  const conv: Settings["conversations"] = {
    ...conversations,
    general: {
      ...conversations.general,
      body: "ここは {{discord.channel.id}}。",
    },
  };
  const { calls, bridge } = setup({}, conv, undefined, undefined, async () => ({
    "discord.channel.id": "chan-1",
  }));

  await bridge.reset({ kind: "channel", channelId: "chan-1", voice: false });

  const put = calls.find((c) => c.method === "PUT");
  assert.deepEqual(put?.body, {
    config: { model: "m", effort: "e", systemPrompt: "ここは chan-1。" },
  });
});

test("最初の変数の取得に時間が掛かっても、後の発言が追い越さない", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0;
  const { calls, bridge } = setup(
    {},
    conversations,
    undefined,
    undefined,
    async () => {
      count += 1;
      if (count === 1) {
        await gate;
      }
      return {};
    },
  );

  const first = bridge.send(message({ messageId: "a", text: "1" }));
  const second = bridge.send(message({ messageId: "b", text: "2" }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 0);
  release();
  await Promise.all([first, second]);

  assert.deepEqual(
    calls.filter((c) => c.method === "POST").map((c) => (c.body as any).text),
    ["1", "2"],
  );
});

test("変数の取得が reject したら、error を出して失敗を通知し、何も送らず、次の発言は送られる", async () => {
  let count = 0;
  const { calls, bridge, notices, logs } = setup(
    {},
    conversations,
    undefined,
    undefined,
    async () => {
      count += 1;
      if (count === 1) {
        throw new Error("lookup failed");
      }
      return {};
    },
  );

  await bridge.send(message({ messageId: "a", text: "1" }));
  await bridge.send(message({ messageId: "b", text: "2" }));

  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.notice.kind, "failure");
  assert.ok(logs().some((l) => l.body === "発言の処理に失敗した。"));
  assert.deepEqual(
    calls.filter((c) => c.method === "POST").map((c) => (c.body as any).text),
    ["2"],
  );
});

test("reset: 変数の取得が reject したら、停止も削除もせず status 無しの delete-failed を返す", async () => {
  const { calls, bridge } = setup(
    {},
    conversations,
    undefined,
    undefined,
    async () => {
      throw new Error("lookup failed");
    },
  );

  const outcome = await bridge.reset({
    kind: "channel",
    channelId: "chan-1",
    voice: false,
  });

  assert.deepEqual(outcome, { kind: "delete-failed" });
  assert.equal(calls.length, 0);
});

test("stop: POST /conversations/{id}/stop を 1 回打ち、204 を返す", async () => {
  const { calls, bridge } = setup();

  const status = await bridge.stop("d:chan-1");

  assert.equal(status, 204);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    ["POST /conversations/d:chan-1/stop"],
  );
});

test("stop: 404 と 500 の status をそのまま返し、reject しない", async () => {
  const { bridge } = setup({
    STOP: [
      async () => new Response(null, { status: 404 }),
      async () => new Response(null, { status: 500 }),
    ],
  });

  assert.equal(await bridge.stop("d:chan-1"), 404);
  assert.equal(await bridge.stop("d:chan-1"), 500);
});

test("stop: 要求に AbortSignal が渡る", async () => {
  const { signals, bridge } = setup();

  await bridge.stop("d:chan-1");

  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal);
});

test("stop: server が応答しなければ、打ち切り時間の後に reject する", async () => {
  const { bridge } = setup({ STOP: [hang] }, conversations, 20);

  await assert.rejects(bridge.stop("d:chan-1"));
});

test("stop: 先の発言の POST を止めている間に呼んでも、発言の完了を待たずに解決する", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls, bridge } = setup({
    POST: [
      async () => {
        await gate;
        return new Response(null, { status: 202 });
      },
    ],
  });

  const sent = bridge.send(message());
  await tick();
  assert.deepEqual(
    calls.map((c) => c.method),
    ["PUT", "POST"],
  );
  const status = await bridge.stop("d:chan-1");

  assert.equal(status, 204);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "PUT /conversations/d:chan-1",
      "POST /conversations/d:chan-1/inputs",
      "POST /conversations/d:chan-1/stop",
    ],
  );
  release();
  await sent;
});

test("送信より前の処理が例外で落ちたら、処理の失敗の見出しで 1 回通知する", async () => {
  const { calls, bridge, notices } = setup();
  const broken = {
    name: "a.pdf",
    size: 1,
    url: "https://x/a",
    get contentType(): string {
      throw new Error("添付を読めない");
    },
  } as unknown as IncomingMessage["attachments"][number];

  await bridge.send(message({ attachments: [broken] }));

  assert.equal(calls.length, 0);
  assert.deepEqual(notices, [
    {
      id: "d:chan-1",
      notice: {
        kind: "failure",
        heading: "発言の処理に失敗した。",
        cause: "添付を読めない",
      },
    },
  ]);
});

test("mention が有効なら、発言者の宛先を登録して correlationId を送る", async () => {
  const { bridge, speakers, inputs } = setup();

  await bridge.send(message({ authorId: "user-7" }));

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7"]);
  assert.deepEqual(
    inputs.map((b) => b.correlationId),
    ["c0"],
  );
});

test("発言を送るたびに宛先を 1 つずつ登録し、correlationId は発言ごとに変わる", async () => {
  const { bridge, speakers, inputs } = setup();

  await bridge.send(message({ authorId: "user-7" }));
  await bridge.send(message({ authorId: "user-8" }));

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7", "user-8"]);
  assert.deepEqual(
    inputs.map((b) => b.correlationId),
    ["c0", "c1"],
  );
});

test("mention: false の会話では、登録せず correlationId も送らない", async () => {
  const off: Settings["conversations"] = {
    ...conversations,
    channels: new Map([
      ["chan-off", { path: "/off.md", mention: false, body: "" }],
    ]),
  };
  const { bridge, speakers, inputs } = setup({}, off);

  await bridge.send(
    message({
      place: { kind: "channel", channelId: "chan-off", voice: false },
    }),
  );

  assert.deepEqual(speakers.all("d:chan-off"), []);
  assert.equal("correlationId" in inputs[0], false);
});

test("mention がユーザ ID の会話では、発言者ではなくそのユーザを登録して correlationId を送る", async () => {
  const target: Settings["conversations"] = {
    ...conversations,
    channels: new Map([
      ["chan-id", { path: "/id.md", mention: "user-9", body: "" }],
    ]),
  };
  const { bridge, speakers, inputs } = setup({}, target);

  await bridge.send(
    message({
      authorId: "user-7",
      place: { kind: "channel", channelId: "chan-id", voice: false },
    }),
  );

  assert.deepEqual(speakers.all("d:chan-id"), ["user-9"]);
  assert.deepEqual(
    inputs.map((b) => b.correlationId),
    ["c0"],
  );
});

test("trigger で送らない発言は何も登録しない", async () => {
  const { bridge, speakers, inputs } = setup();

  await bridge.send(
    message({
      place: { kind: "channel", channelId: "chan-m", voice: false },
      authorId: "user-9",
    }),
  );

  assert.deepEqual(speakers.all("d:chan-m"), []);
  assert.equal(inputs.length, 0);
});

test("入力の POST が 2xx 以外を返したら、登録した宛先を取り除く", async () => {
  const { bridge, speakers } = setup({ POST: [failure(500, "壊れた")] });

  await bridge.send(message({ authorId: "user-7" }));
  await bridge.send(message({ authorId: "user-8" }));

  assert.deepEqual(speakers.all("d:chan-1"), ["user-8"]);
});

test("会話の PUT が 2xx 以外を返したら、入力は送られていないので登録した宛先を取り除く", async () => {
  const { bridge, speakers } = setup({ PUT: [failure(500, "壊れた")] });

  await bridge.send(message({ authorId: "user-7" }));

  assert.deepEqual(speakers.all("d:chan-1"), []);
});

test("入力の POST が投げても、server が受理したかもしれないので宛先は残す", async () => {
  const { bridge, speakers } = setup({
    POST: [() => Promise.reject(new Error("切れた"))],
  });

  await bridge.send(message({ authorId: "user-7" }));

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7"]);
});

test("reset は宛先を消さない", async () => {
  const { bridge, speakers } = setup();
  await bridge.send(message({ authorId: "user-7" }));
  speakers.add("d:other", "user-1");

  await bridge.reset(channelPlace);

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7"]);
  assert.deepEqual(speakers.all("d:other"), ["user-1"]);
});

test("stop は宛先を消さない", async () => {
  const { bridge, speakers } = setup();
  await bridge.send(message({ authorId: "user-7" }));
  speakers.add("d:other", "user-1");

  await bridge.stop("d:chan-1");

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7"]);
  assert.deepEqual(speakers.all("d:other"), ["user-1"]);
});

// 最初の templateVars の呼び出しを release まで止める。キューの先頭の入力を待たせるために使う。
function gatedTemplateVars() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  return {
    release: () => release(),
    templateVars: async (): Promise<Record<string, string>> => {
      if (first) {
        first = false;
        await gate;
      }
      return {};
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("キューで待つ入力は、server へ送るまで宛先を登録しない", async () => {
  const gated = gatedTemplateVars();
  const { bridge, speakers } = setup(
    {},
    conversations,
    undefined,
    undefined,
    gated.templateVars,
  );

  const first = bridge.send(message({ authorId: "user-7" }));
  const second = bridge.send(message({ authorId: "user-8" }));
  await flush();
  assert.deepEqual(speakers.all("d:chan-1"), []);

  gated.release();
  await Promise.all([first, second]);

  assert.deepEqual(speakers.all("d:chan-1"), ["user-7", "user-8"]);
});
