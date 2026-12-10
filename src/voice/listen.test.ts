import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingMessage } from "../discord/messages.ts";
import type { Utterance } from "../discord/voice.ts";
import { collectingLogger } from "../testing/logs.ts";
import { createListener } from "./listen.ts";
import type { Transcript } from "./stt.ts";

function utterance(userId = "u1", channelId = "c1"): Utterance {
  return {
    userId,
    channelId,
    packets: [Buffer.from([1])],
    durationMs: 1000,
  };
}

function heard(text: string, overrides: Partial<Transcript> = {}): Transcript {
  return {
    text,
    durationSec: 1,
    segmentEndSec: text === "" ? 0 : 1,
    avgLogprob: -0.3,
    ...overrides,
  };
}

const BOILERPLATES = ["ご視聴ありがとうございました"];

function setup(
  transcribe: (wav: Buffer) => Promise<Transcript>,
  options: {
    segmentOverrunSec?: number;
    boilerplates?: string[];
    postTranscript?: boolean;
    // 指定した VC では、この設定を使う。
    perChannel?: Record<string, { language: string; postTranscript: boolean }>;
  } = {},
) {
  const { logger, byLevel } = collectingLogger();
  const calls: string[] = [];
  const sent: IncomingMessage[] = [];
  const posted: { conversationId: string; channelId: string; text: string }[] =
    [];
  const wavs: Buffer[] = [];
  const languages: string[] = [];
  const lookups: string[] = [];
  const listener = createListener({
    logger,
    idPrefix: "discord",
    decode: (packets) => Buffer.alloc(packets.length * 2),
    transcribe: async (wav, language) => {
      languages.push(language);
      calls.push("transcribe");
      wavs.push(wav);
      return transcribe(wav);
    },
    voiceSettings: (channelId) => {
      lookups.push(channelId);
      return {
        language: "ja",
        segmentOverrunSec: options.segmentOverrunSec ?? 1,
        boilerplates: options.boilerplates ?? BOILERPLATES,
        postTranscript: options.postTranscript ?? true,
        ...options.perChannel?.[channelId],
      };
    },
    poster: {
      run: async (conversationId, channelId, task) => {
        calls.push("post");
        await task({
          kind: "ok",
          guildId: "g1",
          send: async (content) => {
            posted.push({ conversationId, channelId, text: content });
          },
          sendTyping: async () => {},
          post: async () => "m1",
          edit: async () => {},
        });
        return true;
      },
    },
    onHeard: () => {
      calls.push("heard");
    },
    bridge: {
      send: async (message) => {
        calls.push("send");
        sent.push(message);
      },
    },
  });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return {
    listener,
    calls,
    sent,
    posted,
    wavs,
    languages,
    lookups,
    byLevel,
    settled,
  };
}

test("聞き取った文を引用で投稿してから、会話に入力する", async () => {
  const { listener, calls, sent, posted, wavs, byLevel, settled } = setup(
    async () => heard("こんにちは"),
  );

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe", "heard", "post", "send"]);
  assert.deepEqual(posted, [
    { conversationId: "discord:c1", channelId: "c1", text: "> こんにちは" },
  ]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].place, {
    kind: "channel",
    channelId: "c1",
    voice: true,
  });
  assert.equal(sent[0].authorId, "u1");
  assert.equal(sent[0].text, "こんにちは");
  assert.equal(sent[0].mentioned, true);
  assert.deepEqual(sent[0].attachments, []);
  assert.equal(wavs[0].toString("ascii", 0, 4), "RIFF");
  const line = byLevel("INFO").find(
    (log) => log.body === "VC の発話を聞き取った。",
  );
  assert.equal(line?.attributes["todaimori.voice.text_length"], 5);
  assert.equal(JSON.stringify(line).includes("こんにちは"), false);
});

test("postTranscript が false なら、投稿せずに会話へ入力する", async () => {
  const { listener, calls, sent, posted, settled } = setup(
    async () => heard("こんにちは"),
    { postTranscript: false },
  );

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe", "heard", "send"]);
  assert.deepEqual(posted, []);
  assert.equal(sent[0].text, "こんにちは");
});

test("発話の VC の設定で、聞き取りと投稿を決める。設定は 1 発話に 1 回だけ引く", async () => {
  const { listener, languages, lookups, posted, settled } = setup(
    async () => heard("こんにちは"),
    {
      perChannel: {
        c2: { language: "en", postTranscript: false },
      },
    },
  );

  listener(utterance("u1", "c1"));
  listener(utterance("u1", "c2"));
  await settled();

  assert.deepEqual(lookups, ["c1", "c2"]);
  assert.deepEqual(languages, ["ja", "en"]);
  assert.deepEqual(
    posted.map((post) => post.channelId),
    ["c1"],
  );
});

test("聞き取った文が空なら、投稿も入力もしない", async () => {
  const { listener, calls, settled } = setup(async () => heard(""));

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe"]);
});

test("segment の end が音声の長さを超えるときは、捨てて投稿も入力もしない", async () => {
  const { listener, calls, byLevel, settled } = setup(async () =>
    heard("ご視聴ありがとうございました", { segmentEndSec: 30 }),
  );

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe"]);
  const infos = byLevel("INFO");
  assert.equal(
    infos.some((log) => log.body === "VC の発話を聞き取った。"),
    false,
  );
  const line = infos.find(
    (log) => log.body === "VC の聞き取りを幻聴と判定して捨てた。",
  );
  assert.equal(line?.attributes["todaimori.voice.segment_end_ms"], 30000);
  assert.equal(JSON.stringify(line).includes("ご視聴"), false);
});

test("segment の超過が閾値以内なら捨てず、閾値を小さくすると捨てる", async () => {
  const over = () =>
    heard("こんにちは", { durationSec: 1, segmentEndSec: 2.5 });
  const loose = setup(async () => over(), { segmentOverrunSec: 2 });
  loose.listener(utterance());
  await loose.settled();
  assert.deepEqual(loose.calls, ["transcribe", "heard", "post", "send"]);

  const strict = setup(async () => over(), { segmentOverrunSec: 1 });
  strict.listener(utterance());
  await strict.settled();
  assert.deepEqual(strict.calls, ["transcribe"]);
});

test("定型文の一覧が空なら、定型文でも捨てない", async () => {
  const { listener, calls, settled } = setup(
    async () => heard("ご視聴ありがとうございました"),
    { boilerplates: [] },
  );

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe", "heard", "post", "send"]);
});

test("聞き取った文が定型文なら、投稿も入力もしない", async () => {
  const { listener, calls, byLevel, settled } = setup(async () =>
    heard("ご視聴ありがとうございました。", {
      durationSec: 2,
      segmentEndSec: 1.5,
      avgLogprob: -0.2,
    }),
  );

  listener(utterance());
  await settled();

  assert.deepEqual(calls, ["transcribe"]);
  const infos = byLevel("INFO");
  assert.equal(
    infos.some((log) => log.body === "VC の発話を聞き取った。"),
    false,
  );
  const line = infos.find(
    (log) => log.body === "VC の聞き取りが定型文だったので捨てた。",
  );
  assert.equal(line?.attributes["todaimori.voice.segment_end_ms"], 1500);
  assert.equal(JSON.stringify(line).includes("ご視聴"), false);
});

test("2 つの発話は、前の処理が終わってから次に進む", async () => {
  const release: (() => void)[] = [];
  const { listener, calls, sent, settled } = setup(
    (wav) =>
      new Promise((resolve) => {
        release.push(() => resolve(heard(`文 ${wav.length}`)));
      }),
  );

  listener(utterance("u1"));
  listener(utterance("u2"));
  await settled();
  assert.deepEqual(calls, ["transcribe"]);

  release[0]();
  await settled();
  assert.deepEqual(calls, [
    "transcribe",
    "heard",
    "post",
    "send",
    "transcribe",
  ]);

  release[1]();
  await settled();
  assert.deepEqual(
    sent.map((message) => message.authorId),
    ["u1", "u2"],
  );
});

test("投稿が失敗しても、入力は続ける", async () => {
  const { logger } = collectingLogger();
  const sent: IncomingMessage[] = [];
  const listener = createListener({
    logger,
    idPrefix: "discord",
    decode: () => Buffer.alloc(2),
    transcribe: async () => heard("こんにちは"),
    voiceSettings: () => ({
      language: "ja",
      segmentOverrunSec: 1,
      boilerplates: [],
      postTranscript: true,
    }),
    poster: { run: async () => false },
    onHeard: () => {},
    bridge: { send: async (message) => void sent.push(message) },
  });

  listener(utterance());
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sent.length, 1);
});
