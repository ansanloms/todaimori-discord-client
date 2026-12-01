import assert from "node:assert/strict";
import { test } from "node:test";
import { createAnswerApi } from "./answers.ts";
import type { QuestionAnswer } from "./answers.ts";
import { createApi } from "./api.ts";

function setup(respond: (request: Request) => Response | Promise<Response>) {
  const requests: { url: string; body: unknown }[] = [];
  const fakeFetch = (async (
    input: Request | string | URL,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    requests.push({
      url: new URL(request.url).pathname,
      body: await request.clone().json(),
    });
    return respond(request);
  }) as typeof fetch;
  const api = createAnswerApi(
    createApi("http://server.test", { fetch: fakeFetch }),
  );
  return { api, requests };
}

test("204 は status だけを返し、answer と comment を body に載せる", async () => {
  const { api, requests } = setup(() => new Response(null, { status: 204 }));
  const res = await api.answerApproval("a1", { answer: "deny", comment: "no" });
  assert.deepEqual(res, { status: 204 });
  assert.deepEqual(requests, [
    { url: "/approvals/a1/answer", body: { answer: "deny", comment: "no" } },
  ]);
});

test("失敗の応答から detail を取り出す", async () => {
  const { api } = setup(() =>
    Response.json(
      { type: "t", title: "bad", status: 400, detail: "why" },
      { status: 400 },
    ),
  );
  assert.deepEqual(await api.answerApproval("a1", { answer: "allowAlways" }), {
    status: 400,
    detail: "why",
  });
});

test("detail が無ければ title を使う", async () => {
  const { api } = setup(() =>
    Response.json({ type: "t", title: "gone", status: 404 }, { status: 404 }),
  );
  assert.deepEqual(await api.answerApproval("a1", { answer: "allow" }), {
    status: 404,
    detail: "gone",
  });
});

test("detail や title が文字列でなければ使わない", async () => {
  const { api: withTitle } = setup(() =>
    Response.json({ detail: 1, title: "t" }, { status: 400 }),
  );
  assert.deepEqual(await withTitle.answerApproval("a1", { answer: "allow" }), {
    status: 400,
    detail: "t",
  });
  const { api: withNothing } = setup(() =>
    Response.json({ title: 1 }, { status: 400 }),
  );
  assert.deepEqual(
    await withNothing.answerApproval("a1", { answer: "allow" }),
    { status: 400 },
  );
});

test("本文が JSON でなくても status を返す", async () => {
  const { api } = setup(() => new Response("oops", { status: 500 }));
  assert.deepEqual(await api.answerApproval("a1", { answer: "allow" }), {
    status: 500,
  });
});

test("通信の失敗は reject のまま返す", async () => {
  const { api } = setup(() => {
    throw new Error("down");
  });
  await assert.rejects(api.answerApproval("a1", { answer: "allow" }), /down/);
});

test("answerQuestion: 204 は status だけを返し、body をそのまま送る", async () => {
  const { api, requests } = setup(() => new Response(null, { status: 204 }));
  const body: QuestionAnswer = {
    answer: "reply",
    answers: [{ labels: ["a"] }, { text: "文" }],
  };
  assert.deepEqual(await api.answerQuestion("q1", body), { status: 204 });
  assert.deepEqual(requests, [{ url: "/questions/q1/answer", body }]);
});

test("answerQuestion: 失敗の応答から detail を取り出す", async () => {
  const { api } = setup(() =>
    Response.json(
      { type: "t", title: "bad", status: 400, detail: "why" },
      { status: 400 },
    ),
  );
  assert.deepEqual(await api.answerQuestion("q1", { answer: "decline" }), {
    status: 400,
    detail: "why",
  });
});

test("answerQuestion: detail が無ければ title を使い、JSON でなければ status だけ", async () => {
  const titled = setup(() =>
    Response.json({ type: "t", title: "gone", status: 404 }, { status: 404 }),
  );
  assert.deepEqual(
    await titled.api.answerQuestion("q1", { answer: "decline", comment: "c" }),
    { status: 404, detail: "gone" },
  );
  const plain = setup(() => new Response("oops", { status: 500 }));
  assert.deepEqual(
    await plain.api.answerQuestion("q1", { answer: "decline" }),
    { status: 500 },
  );
});
