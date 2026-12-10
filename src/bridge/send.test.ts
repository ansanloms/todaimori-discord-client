import assert from "node:assert/strict";
import { test } from "node:test";
import { createSender, errorReason } from "./send.ts";
import { createApi } from "../server/api.ts";
import { collectingLogger } from "../testing/logs.ts";

test("errorReason: cause に code があれば code を括弧で添える", () => {
  const error = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
  assert.equal(errorReason(error), "fetch failed (ECONNREFUSED)");
});

test("errorReason: cause が Error で code が無ければ message を添える", () => {
  const error = new TypeError("fetch failed", {
    cause: new Error("証明書が不正"),
  });
  assert.equal(errorReason(error), "fetch failed (証明書が不正)");
});

test("errorReason: cause が無ければ例外の文だけにする", () => {
  assert.equal(errorReason(new Error("boom")), "boom");
  assert.equal(errorReason("文字列"), "文字列");
});

test("errorReason: cause の取り出しが投げても例外の文だけにする", () => {
  const error = new Error("boom");
  Object.defineProperty(error, "cause", {
    get() {
      throw new Error("getter");
    },
  });
  assert.equal(errorReason(error), "boom");
});

test("errorReason: 使える情報が無い cause は無視する", () => {
  assert.equal(errorReason(new Error("boom", { cause: 42 })), "boom");
  assert.equal(errorReason(new Error("boom", { cause: { code: 1 } })), "boom");
});

test("send: detail が無く title がある失敗応答は、title を原因の文に入れる", async () => {
  const { logger } = collectingLogger("DEBUG");
  const fetchFn = (async () =>
    new Response(JSON.stringify({ title: "Bad Gateway" }), {
      status: 502,
      headers: { "content-type": "application/problem+json" },
    })) as typeof fetch;
  const sender = createSender({
    api: createApi("http://server.test", { fetch: fetchFn }),
    logger,
  });
  const result = await sender.send({
    id: "d:100",
    config: { model: "m", effort: "e" },
    text: "hi",
    context: {},
  });
  assert.deepEqual(result, {
    ok: false,
    reason: "server が 502 を返した。Bad Gateway",
    rejected: true,
  });
});

test("send: correlationId があれば POST の json に入れ、無ければキーごと送らない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const bodies: Record<string, unknown>[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      bodies.push(JSON.parse(await request.text()));
      return new Response(null, { status: 202 });
    }
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const sender = createSender({
    api: createApi("http://server.test", { fetch: fetchFn }),
    logger,
  });
  const base = {
    id: "d:100",
    config: { model: "m", effort: "e" },
    text: "hi",
    context: {},
  };

  await sender.send({ ...base, correlationId: "c-1" });
  await sender.send(base);

  assert.deepEqual(bodies, [
    { text: "hi", correlationId: "c-1" },
    { text: "hi" },
  ]);
});

test("send: synthetic が true なら POST の json に入れ、無ければキーごと送らない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const bodies: Record<string, unknown>[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      bodies.push(JSON.parse(await request.text()));
      return new Response(null, { status: 202 });
    }
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const sender = createSender({
    api: createApi("http://server.test", { fetch: fetchFn }),
    logger,
  });
  const base = {
    id: "d:100",
    config: { model: "m", effort: "e" },
    text: "hi",
    context: {},
  };

  await sender.send({ ...base, synthetic: true });
  await sender.send(base);

  assert.deepEqual(bodies, [{ text: "hi", synthetic: true }, { text: "hi" }]);
});

test("send: rejected は入力の POST が 2xx 以外の応答のときだけ付く (通信の失敗には付かない)", async () => {
  const { logger } = collectingLogger("DEBUG");
  const request = {
    id: "d:100",
    config: { model: "m", effort: "e" },
    text: "hi",
    context: {},
  };
  const senderFor = (fetchFn: typeof fetch) =>
    createSender({
      api: createApi("http://server.test", { fetch: fetchFn }),
      logger,
    });

  const postRejected = await senderFor(
    (async (input: string | URL | Request, init?: RequestInit) =>
      new Response(null, {
        status: new Request(input, init).method === "POST" ? 500 : 201,
      })) as typeof fetch,
  ).send(request);
  assert.equal(postRejected.ok, false);
  assert.equal("rejected" in postRejected && postRejected.rejected, true);

  const putRejected = await senderFor(
    (async () => new Response(null, { status: 500 })) as typeof fetch,
  ).send(request);
  assert.equal(putRejected.ok, false);
  assert.equal("rejected" in putRejected && putRejected.rejected, true);

  const postThrew = await senderFor((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    if (new Request(input, init).method === "POST") {
      throw new Error("切れた");
    }
    return new Response(null, { status: 201 });
  }) as typeof fetch).send(request);
  assert.equal(postThrew.ok, false);
  assert.equal("rejected" in postThrew, false);
});

test("send: permissionMode があれば PUT の config に載せ、無ければキーごと送らない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const configs: unknown[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    if (request.method === "PUT") {
      configs.push(JSON.parse(await request.text()).config);
      return new Response(null, { status: 201 });
    }
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  const sender = createSender({
    api: createApi("http://server.test", { fetch: fetchFn }),
    logger,
  });
  const base = { id: "d:100", text: "hi", context: {} };

  await sender.send({
    ...base,
    config: { model: "m", effort: "e", permissionMode: "plan" },
  });
  await sender.send({ ...base, config: { model: "m", effort: "e" } });

  assert.deepEqual(configs, [
    { model: "m", effort: "e", permissionMode: "plan" },
    { model: "m", effort: "e" },
  ]);
});
