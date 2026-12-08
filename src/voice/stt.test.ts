import assert from "node:assert/strict";
import { test } from "node:test";
import { collectingLogger } from "../testing/logs.ts";
import { createStt } from "./stt.ts";

function setup(
  respond: () => Response | Promise<Response>,
  language: () => string = () => "ja",
) {
  const { logger, byLevel } = collectingLogger();
  const calls: { url: string; init: RequestInit }[] = [];
  const stt = createStt({
    url: "http://stt.example.com",
    language,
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
    Response.json({
      text: "  こんにちは \n",
      duration: 1.5,
      segments: [
        { end: 0.8, avg_logprob: -0.2 },
        { end: 1.2, avg_logprob: -0.5 },
        "x",
        { end: "a", avg_logprob: null },
      ],
    }),
  );

  const result = await stt.transcribe(Buffer.from([1, 2, 3]));

  assert.deepEqual(result, {
    text: "こんにちは",
    durationSec: 1.5,
    segmentEndSec: 1.2,
    avgLogprob: -0.5,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "http://stt.example.com/asr?language=ja&output=json&vad_filter=true&encode=true",
  );
  assert.equal(calls[0].init.method, "POST");
  const form = calls[0].init.body as FormData;
  const file = form.get("audio_file") as File;
  assert.equal(file.size, 3);
});

test("url が / で終わっていても path が重ならない", async () => {
  const { logger } = collectingLogger();
  let requested = "";
  const stt = createStt({
    url: "http://stt.example.com/base/",
    language: () => "ja",
    logger,
    fetch: async (input) => {
      requested = String(input);
      return Response.json({ text: "a" });
    },
  });

  await stt.transcribe(Buffer.alloc(1));

  assert.equal(
    requested,
    "http://stt.example.com/base/asr?language=ja&output=json&vad_filter=true&encode=true",
  );
});

test("language は要求のたびに query へ入れる", async () => {
  let language = "en";
  const { stt, calls } = setup(
    () => Response.json({ text: "a" }),
    () => language,
  );

  await stt.transcribe(Buffer.alloc(1));
  language = "ko";
  await stt.transcribe(Buffer.alloc(1));

  assert.match(calls[0].url, /[?&]language=en&/);
  assert.match(calls[1].url, /[?&]language=ko&/);
});

const FAILED = {
  text: "",
  durationSec: 0,
  segmentEndSec: 0,
  avgLogprob: null,
};

test("HTTP の失敗は warn を出して空の結果を返す", async () => {
  const { stt, byLevel } = setup(() => new Response("x", { status: 500 }));

  assert.deepEqual(await stt.transcribe(Buffer.alloc(1)), FAILED);
  assert.equal(byLevel("WARN").length, 1);
});

test("fetch が投げても warn を出して空の結果を返す", async () => {
  const { stt, byLevel } = setup(() => {
    throw new Error("接続できない。");
  });

  assert.deepEqual(await stt.transcribe(Buffer.alloc(1)), FAILED);
  assert.equal(byLevel("WARN").length, 1);
});

test("無音は text が空で segment が無い", async () => {
  const { stt } = setup(() => Response.json({ text: "", segments: [] }));

  assert.deepEqual(await stt.transcribe(Buffer.alloc(1)), FAILED);
});
