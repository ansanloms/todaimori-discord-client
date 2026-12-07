import assert from "node:assert/strict";
import { test } from "node:test";
import { collectingLogger } from "../testing/logs.ts";
import { createStt } from "./stt.ts";

function setup(respond: () => Response | Promise<Response>) {
  const { logger, byLevel } = collectingLogger();
  const calls: { url: string; init: RequestInit }[] = [];
  const stt = createStt({
    url: "http://stt.example.com",
    logger,
    fetch: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return respond();
    },
  });
  return { stt, calls, byLevel };
}

test("path と field を送り、text を trim して返す", async () => {
  const { stt, calls } = setup(() =>
    Response.json({ text: "  こんにちは \n" }),
  );

  const text = await stt.transcribe(Buffer.from([1, 2, 3]));

  assert.equal(text, "こんにちは");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://stt.example.com/v1/audio/transcriptions");
  assert.equal(calls[0].init.method, "POST");
  const form = calls[0].init.body as FormData;
  assert.equal(form.get("model"), "whisper-1");
  assert.equal(form.get("language"), "ja");
  const file = form.get("file") as File;
  assert.equal(file.size, 3);
});

test("url が / で終わっていても path が重ならない", async () => {
  const { logger } = collectingLogger();
  let requested = "";
  const stt = createStt({
    url: "http://stt.example.com/base/",
    logger,
    fetch: async (input) => {
      requested = String(input);
      return Response.json({ text: "a" });
    },
  });

  await stt.transcribe(Buffer.alloc(1));

  assert.equal(
    requested,
    "http://stt.example.com/base/v1/audio/transcriptions",
  );
});

test("HTTP の失敗は warn を出して空文字を返す", async () => {
  const { stt, byLevel } = setup(() => new Response("x", { status: 500 }));

  assert.equal(await stt.transcribe(Buffer.alloc(1)), "");
  assert.equal(byLevel("WARN").length, 1);
});

test("fetch が投げても warn を出して空文字を返す", async () => {
  const { stt, byLevel } = setup(() => {
    throw new Error("接続できない。");
  });

  assert.equal(await stt.transcribe(Buffer.alloc(1)), "");
  assert.equal(byLevel("WARN").length, 1);
});
