import { expect, test } from "bun:test";
import { createSender, errorReason } from "./send.ts";
import { createApi } from "../server/api.ts";
import { collectingLogger } from "../testing/logs.ts";

test("errorReason: cause に code があれば code を括弧で添える", () => {
  const error = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
  expect(errorReason(error)).toBe("fetch failed (ECONNREFUSED)");
});

test("errorReason: cause が Error で code が無ければ message を添える", () => {
  const error = new TypeError("fetch failed", {
    cause: new Error("証明書が不正"),
  });
  expect(errorReason(error)).toBe("fetch failed (証明書が不正)");
});

test("errorReason: cause が無ければ例外の文だけにする", () => {
  expect(errorReason(new Error("boom"))).toBe("boom");
  expect(errorReason("文字列")).toBe("文字列");
});

test("errorReason: cause の取り出しが投げても例外の文だけにする", () => {
  const error = new Error("boom");
  Object.defineProperty(error, "cause", {
    get() {
      throw new Error("getter");
    },
  });
  expect(errorReason(error)).toBe("boom");
});

test("errorReason: 使える情報が無い cause は無視する", () => {
  expect(errorReason(new Error("boom", { cause: 42 }))).toBe("boom");
  expect(errorReason(new Error("boom", { cause: { code: 1 } }))).toBe("boom");
});

test("errorReason: cause が無く TypeError が code を持てば fetch failed (code) にする", () => {
  const error = Object.assign(
    new TypeError(
      "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
    ),
    { code: "ECONNREFUSED" },
  );
  expect(errorReason(error)).toBe("fetch failed (ECONNREFUSED)");
});

test("errorReason: TypeError でない例外や、使える code が無い TypeError は例外の文だけにする", () => {
  const fileError = Object.assign(new Error("ENOENT: no such file"), {
    code: "ENOENT",
  });
  expect(errorReason(fileError)).toBe("ENOENT: no such file");
  expect(errorReason(Object.assign(new TypeError("boom"), { code: 1 }))).toBe(
    "boom",
  );
  expect(errorReason(Object.assign(new TypeError("boom"), { code: "" }))).toBe(
    "boom",
  );
  const throwing = new TypeError("boom");
  Object.defineProperty(throwing, "code", {
    get() {
      throw new Error("getter");
    },
  });
  expect(errorReason(throwing)).toBe("boom");
});

test("errorReason: TypeError の code が errno の形なら fetch failed (code) にする", () => {
  const error = Object.assign(new TypeError("boom"), { code: "ETIMEDOUT" });
  expect(errorReason(error)).toBe("fetch failed (ETIMEDOUT)");
});

test("errorReason: TypeError の code が errno の形でなければ例外の文だけにする", () => {
  const cases = [
    [
      "ERR_INVALID_ARG_TYPE",
      "The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received type number (123)",
    ],
    ["ERR_INVALID_URL", "fetch() URL is invalid"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "self signed certificate"],
    ["ConnectionRefused", "boom"],
  ] as const;
  for (const [code, message] of cases) {
    const error = Object.assign(new TypeError(message), { code });
    expect(errorReason(error)).toBe(message);
  }
});

test("errorReason: cause の情報は TypeError 自体の code より優先する", () => {
  const error = Object.assign(
    new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
    { code: "ECONNREFUSED" },
  );
  expect(errorReason(error)).toBe("fetch failed (ECONNRESET)");
});

test("send: detail が無く title がある失敗応答は、title を原因の文に入れる", async () => {
  const { logger } = collectingLogger("DEBUG");
  const fetchFn = (async () =>
    new Response(JSON.stringify({ title: "Bad Gateway" }), {
      status: 502,
      headers: { "content-type": "application/problem+json" },
    })) as unknown as typeof fetch;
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
  expect(result).toStrictEqual({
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
    const request = new Request(input as Request, init);
    if (request.method === "POST") {
      bodies.push(JSON.parse(await request.text()));
      return new Response(null, { status: 202 });
    }
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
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

  expect(bodies).toStrictEqual([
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
    const request = new Request(input as Request, init);
    if (request.method === "POST") {
      bodies.push(JSON.parse(await request.text()));
      return new Response(null, { status: 202 });
    }
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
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

  expect(bodies).toStrictEqual([
    { text: "hi", synthetic: true },
    { text: "hi" },
  ]);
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
        status:
          new Request(input as Request, init).method === "POST" ? 500 : 201,
      })) as unknown as typeof fetch,
  ).send(request);
  expect(postRejected.ok).toBe(false);
  expect("rejected" in postRejected && postRejected.rejected).toBe(true);

  const putRejected = await senderFor(
    (async () =>
      new Response(null, { status: 500 })) as unknown as typeof fetch,
  ).send(request);
  expect(putRejected.ok).toBe(false);
  expect("rejected" in putRejected && putRejected.rejected).toBe(true);

  const postThrew = await senderFor((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    if (new Request(input as Request, init).method === "POST") {
      throw new Error("切れた");
    }
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch).send(request);
  expect(postThrew.ok).toBe(false);
  expect("rejected" in postThrew).toBe(false);
});

test("send: permissionMode があれば PUT の config に載せ、無ければキーごと送らない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const configs: unknown[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input as Request, init);
    if (request.method === "PUT") {
      configs.push(JSON.parse(await request.text()).config);
      return new Response(null, { status: 201 });
    }
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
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

  expect(configs).toStrictEqual([
    { model: "m", effort: "e", permissionMode: "plan" },
    { model: "m", effort: "e" },
  ]);
});
