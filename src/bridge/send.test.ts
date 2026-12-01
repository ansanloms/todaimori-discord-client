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
  });
});
