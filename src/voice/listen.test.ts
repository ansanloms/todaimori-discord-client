import { inspect } from "node:util";
import { expect, test } from "bun:test";
import type { IncomingMessage } from "../discord/messages.ts";
import type { Utterance } from "../discord/voice.ts";
import { recordingLogger } from "../testing/logger.ts";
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
  const logger = recordingLogger();
  const { linesOf } = logger;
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
    linesOf,
    settled,
  };
}

test("聞き取った文を引用で投稿してから、会話に入力する", async () => {
  const { listener, calls, sent, posted, wavs, linesOf, settled } = setup(
    async () => heard("こんにちは"),
  );

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe", "heard", "post", "send"]);
  expect(posted).toStrictEqual([
    { conversationId: "discord:c1", channelId: "c1", text: "> こんにちは" },
  ]);
  expect(sent.length).toBe(1);
  expect(sent[0].place).toStrictEqual({
    kind: "channel",
    channelId: "c1",
    voice: true,
  });
  expect(sent[0].authorId).toBe("u1");
  expect(sent[0].text).toBe("こんにちは");
  expect(sent[0].mentioned).toBe(true);
  expect(sent[0].attachments).toStrictEqual([]);
  expect(wavs[0].toString("ascii", 0, 4)).toBe("RIFF");
  const line = linesOf("info").find(
    (log) => log.msg === "VC の発話を聞き取った。",
  );
  expect(line?.context["todaimori.voice.text_length"]).toBe(5);
  expect(inspect(line, { depth: Infinity }).includes("こんにちは")).toBe(false);
});

test("postTranscript が false なら、投稿せずに会話へ入力する", async () => {
  const { listener, calls, sent, posted, settled } = setup(
    async () => heard("こんにちは"),
    { postTranscript: false },
  );

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe", "heard", "send"]);
  expect(posted).toStrictEqual([]);
  expect(sent[0].text).toBe("こんにちは");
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

  expect(lookups).toStrictEqual(["c1", "c2"]);
  expect(languages).toStrictEqual(["ja", "en"]);
  expect(posted.map((post) => post.channelId)).toStrictEqual(["c1"]);
});

test("聞き取った文が空なら、投稿も入力もしない", async () => {
  const { listener, calls, settled } = setup(async () => heard(""));

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe"]);
});

test("segment の end が音声の長さを超えるときは、捨てて投稿も入力もしない", async () => {
  const { listener, calls, linesOf, settled } = setup(async () =>
    heard("ご視聴ありがとうございました", { segmentEndSec: 30 }),
  );

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe"]);
  const infos = linesOf("info");
  expect(infos.some((log) => log.msg === "VC の発話を聞き取った。")).toBe(
    false,
  );
  const line = infos.find(
    (log) => log.msg === "VC の聞き取りを幻聴と判定して捨てた。",
  );
  expect(line?.context["todaimori.voice.segment_end_ms"]).toBe(30000);
  expect(inspect(line, { depth: Infinity }).includes("ご視聴")).toBe(false);
});

test("segment の超過が閾値以内なら捨てず、閾値を小さくすると捨てる", async () => {
  const over = () =>
    heard("こんにちは", { durationSec: 1, segmentEndSec: 2.5 });
  const loose = setup(async () => over(), { segmentOverrunSec: 2 });
  loose.listener(utterance());
  await loose.settled();
  expect(loose.calls).toStrictEqual(["transcribe", "heard", "post", "send"]);

  const strict = setup(async () => over(), { segmentOverrunSec: 1 });
  strict.listener(utterance());
  await strict.settled();
  expect(strict.calls).toStrictEqual(["transcribe"]);
});

test("定型文の一覧が空なら、定型文でも捨てない", async () => {
  const { listener, calls, settled } = setup(
    async () => heard("ご視聴ありがとうございました"),
    { boilerplates: [] },
  );

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe", "heard", "post", "send"]);
});

test("聞き取った文が定型文なら、投稿も入力もしない", async () => {
  const { listener, calls, linesOf, settled } = setup(async () =>
    heard("ご視聴ありがとうございました。", {
      durationSec: 2,
      segmentEndSec: 1.5,
      avgLogprob: -0.2,
    }),
  );

  listener(utterance());
  await settled();

  expect(calls).toStrictEqual(["transcribe"]);
  const infos = linesOf("info");
  expect(infos.some((log) => log.msg === "VC の発話を聞き取った。")).toBe(
    false,
  );
  const line = infos.find(
    (log) => log.msg === "VC の聞き取りが定型文だったので捨てた。",
  );
  expect(line?.context["todaimori.voice.segment_end_ms"]).toBe(1500);
  expect(inspect(line, { depth: Infinity }).includes("ご視聴")).toBe(false);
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
  expect(calls).toStrictEqual(["transcribe"]);

  release[0]();
  await settled();
  expect(calls).toStrictEqual([
    "transcribe",
    "heard",
    "post",
    "send",
    "transcribe",
  ]);

  release[1]();
  await settled();
  expect(sent.map((message) => message.authorId)).toStrictEqual(["u1", "u2"]);
});

test("投稿が失敗しても、入力は続ける", async () => {
  const logger = recordingLogger();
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

  expect(sent.length).toBe(1);
});
