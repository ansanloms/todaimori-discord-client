import { expect, test } from "bun:test";
import type { VoicevoxSettings } from "../settings/load.ts";
import { collectingLogger } from "../testing/logs.ts";
import { createTts } from "./tts.ts";

const DEFAULTS: VoicevoxSettings = {
  speaker: 3,
  speedScale: null,
  pitchScale: null,
  intonationScale: null,
};

// data の前に LIST チャンク (奇数長で、パディングが 1 バイト付く) を挟んだ wav。
function wav(pcm: Buffer, declaredSize = pcm.length): Buffer {
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ", 0, "latin1");
  fmt.writeUInt32LE(16, 4);
  const list = Buffer.concat([
    Buffer.from("LIST", "latin1"),
    Buffer.from([3, 0, 0, 0]),
    Buffer.from([9, 9, 9, 0]),
  ]);
  const data = Buffer.concat([
    Buffer.from("data", "latin1"),
    Buffer.from([
      declaredSize & 0xff,
      (declaredSize >> 8) & 0xff,
      (declaredSize >> 16) & 0xff,
      (declaredSize >>> 24) & 0xff,
    ]),
    pcm,
  ]);
  return Buffer.concat([
    Buffer.from("RIFF", "latin1"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("WAVE", "latin1"),
    fmt,
    list,
    data,
  ]);
}

function setup(
  respond: (url: URL, init: RequestInit) => Response | Promise<Response>,
  url = "http://tts.example.com",
) {
  const { logger, byLevel } = collectingLogger();
  const calls: { url: URL; init: RequestInit }[] = [];
  const tts = createTts({
    url,
    logger,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(input));
      calls.push({ url: target, init: init ?? {} });
      return respond(target, init ?? {});
    }) as unknown as typeof fetch,
  });
  return { tts, calls, byLevel };
}

const queryResponse = () =>
  Response.json({
    speedScale: 1,
    pitchScale: 0,
    intonationScale: 1,
    volumeScale: 1,
    pauseLengthScale: 1,
    prePhonemeLength: 0.1,
    postPhonemeLength: 0.1,
    outputSamplingRate: 24000,
    outputStereo: false,
  });

test("audio_query の JSON を上書きして synthesis へ送り、data チャンクの PCM を返す", async () => {
  const pcm = Buffer.from([1, 2, 3, 4]);
  const { tts, calls } = setup((url) =>
    url.pathname === "/audio_query" ? queryResponse() : new Response(wav(pcm)),
  );

  const result = await tts.synthesize("こんにちは。", {
    speaker: 8,
    speedScale: 1.2,
    pitchScale: null,
    intonationScale: 0.5,
  });

  expect(result).toStrictEqual(pcm);
  expect(calls.length).toBe(2);
  expect(calls[0].init.method).toBe("POST");
  expect(calls[0].url.pathname).toBe("/audio_query");
  expect(calls[0].url.searchParams.get("text")).toBe("こんにちは。");
  expect(calls[0].url.searchParams.get("speaker")).toBe("8");
  expect(calls[1].init.method).toBe("POST");
  expect(calls[1].url.pathname).toBe("/synthesis");
  expect(calls[1].url.searchParams.get("speaker")).toBe("8");
  expect(calls[1].init.headers).toStrictEqual({
    "Content-Type": "application/json",
  });
  expect(JSON.parse(String(calls[1].init.body))).toStrictEqual({
    speedScale: 1.2,
    pitchScale: 0,
    intonationScale: 0.5,
    volumeScale: 1,
    pauseLengthScale: 1,
    prePhonemeLength: 0,
    postPhonemeLength: 0,
    outputSamplingRate: 48000,
    outputStereo: true,
  });
});

test("設定が null の項目は audio_query の値のまま送る", async () => {
  const { tts, calls } = setup((url) =>
    url.pathname === "/audio_query"
      ? queryResponse()
      : new Response(wav(Buffer.from([1, 2]))),
  );

  await tts.synthesize("a", DEFAULTS);

  const body = JSON.parse(String(calls[1].init.body));
  expect(body.speedScale).toBe(1);
  expect(body.pitchScale).toBe(0);
  expect(body.intonationScale).toBe(1);
});

test("data の長さが残りを超えていても、残りまでを返す", async () => {
  const pcm = Buffer.from([5, 6, 7, 8]);
  const { tts } = setup((url) =>
    url.pathname === "/audio_query"
      ? queryResponse()
      : new Response(wav(pcm, 0xffffffff)),
  );

  expect(await tts.synthesize("a", DEFAULTS)).toStrictEqual(pcm);
});

test("url が / で終わっていても path が重ならない", async () => {
  const { tts, calls } = setup(
    (url) =>
      url.pathname === "/audio_query"
        ? queryResponse()
        : new Response(wav(Buffer.from([1, 2]))),
    "http://tts.example.com/",
  );

  await tts.synthesize("a", DEFAULTS);

  expect(calls[0].url.pathname).toBe("/audio_query");
});

test("audio_query の失敗は warn を出して空の Buffer を返す", async () => {
  const { tts, calls, byLevel } = setup(
    () => new Response("x", { status: 500 }),
  );

  const result = await tts.synthesize("a", DEFAULTS);

  expect(result.length).toBe(0);
  expect(calls.length).toBe(1);
  expect(byLevel("WARN").length).toBe(1);
});

test("synthesis の失敗と、wav でない応答は warn を出して空の Buffer を返す", async () => {
  for (const second of [
    () => new Response("x", { status: 500 }),
    () => new Response("not a wav"),
  ]) {
    const { tts, byLevel } = setup((url) =>
      url.pathname === "/audio_query" ? queryResponse() : second(),
    );

    expect((await tts.synthesize("a", DEFAULTS)).length).toBe(0);
    expect(byLevel("WARN").length).toBe(1);
  }
});

test("fetch が投げても warn を出して空の Buffer を返す", async () => {
  const { tts, byLevel } = setup(() => {
    throw new Error("接続できない");
  });

  expect((await tts.synthesize("a", DEFAULTS)).length).toBe(0);
  expect(byLevel("WARN").length).toBe(1);
});
