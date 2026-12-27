import { expect, test } from "bun:test";
import { recordingLogger } from "../testing/logger.ts";
import { createStt } from "./stt.ts";

function setup(respond: () => Response | Promise<Response>) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const calls: { url: string; init: RequestInit }[] = [];
  const stt = createStt({
    url: "http://stt.example.com",
    logger,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return respond();
    }) as unknown as typeof fetch,
  });
  return { stt, calls, linesOf };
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

  const result = await stt.transcribe(Buffer.from([1, 2, 3]), "ja");

  expect(result).toStrictEqual({
    text: "こんにちは",
    durationSec: 1.5,
    segmentEndSec: 1.2,
    avgLogprob: -0.5,
  });
  expect(calls.length).toBe(1);
  expect(calls[0].url).toBe(
    "http://stt.example.com/asr?language=ja&output=json&vad_filter=true&encode=true",
  );
  expect(calls[0].init.method).toBe("POST");
  const form = calls[0].init.body as FormData;
  const file = form.get("audio_file") as File;
  expect(file.size).toBe(3);
});

test("url が / で終わっていても path が重ならない", async () => {
  const logger = recordingLogger();
  let requested = "";
  const stt = createStt({
    url: "http://stt.example.com/base/",
    logger,
    fetch: (async (input: string | URL | Request) => {
      requested = String(input);
      return Response.json({ text: "a" });
    }) as unknown as typeof fetch,
  });

  await stt.transcribe(Buffer.alloc(1), "ja");

  expect(requested).toBe(
    "http://stt.example.com/base/asr?language=ja&output=json&vad_filter=true&encode=true",
  );
});

test("language は引数を query へ入れる", async () => {
  const { stt, calls } = setup(() => Response.json({ text: "a" }));

  await stt.transcribe(Buffer.alloc(1), "en");
  await stt.transcribe(Buffer.alloc(1), "ko");

  expect(calls[0].url).toMatch(/[?&]language=en&/);
  expect(calls[1].url).toMatch(/[?&]language=ko&/);
});

const FAILED = {
  text: "",
  durationSec: 0,
  segmentEndSec: 0,
  avgLogprob: null,
};

test("HTTP の失敗は warn を出して空の結果を返す", async () => {
  const { stt, linesOf } = setup(() => new Response("x", { status: 500 }));

  expect(await stt.transcribe(Buffer.alloc(1), "ja")).toStrictEqual(FAILED);
  expect(linesOf("warn").length).toBe(1);
});

test("fetch が投げても warn を出して空の結果を返す", async () => {
  const { stt, linesOf } = setup(() => {
    throw new Error("接続できない。");
  });

  expect(await stt.transcribe(Buffer.alloc(1), "ja")).toStrictEqual(FAILED);
  expect(linesOf("warn").length).toBe(1);
});

test("無音は text が空で segment が無い", async () => {
  const { stt } = setup(() => Response.json({ text: "", segments: [] }));

  expect(await stt.transcribe(Buffer.alloc(1), "ja")).toStrictEqual(FAILED);
});
