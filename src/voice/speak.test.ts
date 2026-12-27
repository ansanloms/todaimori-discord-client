import { inspect } from "node:util";
import { expect, test } from "bun:test";
import { recordingLogger } from "../testing/logger.ts";
import type { VoicevoxSettings } from "../settings/load.ts";
import { createSpeaker } from "./speak.ts";

const VOICEVOX: VoicevoxSettings = {
  speaker: 3,
  speedScale: null,
  pitchScale: null,
  intonationScale: null,
};

// 外から解決できる Promise。
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(
  options: { synthesize?: (text: string) => Promise<Buffer | null> } = {},
) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const synthesized: string[] = [];
  const voicevoxes: VoicevoxSettings[] = [];
  const plays: { pcm: string; done: (played?: boolean) => void }[] = [];
  let halts = 0;
  const speaker = createSpeaker({
    logger,
    synthesize: async (text, voicevox) => {
      synthesized.push(text);
      voicevoxes.push(voicevox);
      return options.synthesize
        ? options.synthesize(text)
        : Buffer.from(`pcm:${text}`);
    },
    play: (pcm) => {
      const gate = deferred<boolean>();
      plays.push({
        pcm: pcm.toString(),
        done: (played = true) => gate.resolve(played),
      });
      return gate.promise;
    },
    halt: () => {
      halts += 1;
      // 再生中の音声は止められると解決する。
      for (const play of plays) {
        play.done();
      }
    },
  });
  return {
    speaker,
    synthesized,
    voicevoxes,
    plays,
    halts: () => halts,
    linesOf,
  };
}

test("積んだ文は、enqueue に渡した voicevox で合成する", async () => {
  const { speaker, voicevoxes, plays } = setup();
  const first = { ...VOICEVOX, speaker: 8 };
  const second = { ...VOICEVOX, speaker: 1 };

  speaker.enqueue(["一。", "二。"], first);
  speaker.enqueue(["三。"], second);
  await tick();
  plays[0].done();
  await tick();
  plays[1].done();
  await tick();

  expect(voicevoxes).toStrictEqual([first, first, second]);
});

test("文ごとに元の順で再生し、次の文は再生中に合成を始める", async () => {
  const { speaker, synthesized, plays } = setup();

  speaker.enqueue(["一。", "二。", "三。"], VOICEVOX);
  await tick();
  expect(synthesized).toStrictEqual(["一。", "二。"]);
  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。"]);

  plays[0].done();
  await tick();
  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。", "pcm:二。"]);
  expect(synthesized).toStrictEqual(["一。", "二。", "三。"]);

  plays[1].done();
  await tick();
  plays[2].done();
  await tick();
  expect(plays.map((p) => p.pcm)).toStrictEqual([
    "pcm:一。",
    "pcm:二。",
    "pcm:三。",
  ]);
});

test("合成の結果が空の文は飛ばす", async () => {
  const { speaker, plays } = setup({
    synthesize: async (text) =>
      text === "二。" ? Buffer.alloc(0) : Buffer.from(text),
  });

  speaker.enqueue(["一。", "二。", "三。"], VOICEVOX);
  await tick();
  plays[0].done();
  await tick();

  expect(plays.map((p) => p.pcm)).toStrictEqual(["一。", "三。"]);
});

test("stop は halt を呼び、残りと並んでいる分を再生しない", async () => {
  const { speaker, plays, halts, linesOf } = setup();

  speaker.enqueue(["一。", "二。"], VOICEVOX);
  speaker.enqueue(["三。"], VOICEVOX);
  await tick();
  speaker.stop();
  await tick();

  expect(halts()).toBe(1);
  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。"]);
  expect(linesOf("info").length).toBe(1);
});

test("stop の前に始まった合成が終わっても再生しない", async () => {
  const gate = deferred<Buffer>();
  const { speaker, plays } = setup({ synthesize: () => gate.promise });

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  speaker.stop();
  gate.resolve(Buffer.from("遅れた"));
  await tick();

  expect(plays.length).toBe(0);
});

test("止めるものが無い stop は止めたログを出さない。文そのものはログに出さない", async () => {
  const { speaker, plays, linesOf } = setup();

  speaker.stop();
  expect(linesOf("info").length).toBe(0);

  speaker.enqueue(["秘密の文。"], VOICEVOX);
  await tick();
  plays[0].done();
  await tick();
  speaker.stop();
  expect(linesOf("info").length).toBe(0);

  speaker.enqueue(["秘密の文。"], VOICEVOX);
  await tick();
  speaker.stop();

  const infos = linesOf("info");
  expect(infos.length).toBe(1);
  expect(!inspect(infos, { depth: Infinity }).includes("秘密")).toBe(true);
});

test("空の配列を積んでも何もしない", async () => {
  const { speaker, synthesized, linesOf } = setup();

  speaker.enqueue([], VOICEVOX);
  await tick();

  expect(synthesized.length).toBe(0);
  expect(linesOf("info").length).toBe(0);
});

test("合成が返らないまま stop しても、次の enqueue は古い合成の完了を待たずに始まる", async () => {
  const stuck = deferred<Buffer>();
  const { speaker, synthesized, plays } = setup({
    synthesize: (text) =>
      text === "古い。" ? stuck.promise : Promise.resolve(Buffer.from(text)),
  });

  speaker.enqueue(["古い。"], VOICEVOX);
  await tick();
  speaker.stop();
  speaker.enqueue(["新しい。"], VOICEVOX);
  await tick();
  expect(synthesized).toStrictEqual(["古い。", "新しい。"]);
  expect(plays.map((p) => p.pcm)).toStrictEqual(["新しい。"]);

  // 古い合成が返っても再生しない。
  stuck.resolve(Buffer.from("古い。"));
  await tick();
  expect(plays.map((p) => p.pcm)).toStrictEqual(["新しい。"]);
});

test("enqueue は積んだ単位をまたいで元の順に再生する", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  speaker.enqueue(["二。", "三。"], VOICEVOX);
  await tick();
  for (let i = 0; i < 3; i += 1) {
    plays[i]?.done();
    await tick();
  }

  expect(plays.map((p) => p.pcm)).toStrictEqual([
    "pcm:一。",
    "pcm:二。",
    "pcm:三。",
  ]);
});

test("再生中に積んだ文の合成は、再生の終わりを待たずに始まる", async () => {
  const { speaker, synthesized, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  expect(synthesized).toStrictEqual(["一。"]);

  speaker.enqueue(["二。", "三。"], VOICEVOX);
  await tick();
  expect(synthesized).toStrictEqual(["一。", "二。"]);
  expect(plays.length).toBe(1);
});

test("待ちが空になった後に積んでも再生される", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  plays[0].done();
  await tick();
  speaker.enqueue(["二。"], VOICEVOX);
  await tick();

  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。", "pcm:二。"]);
});

test("enqueue の後の stop は待ちを捨て、その後に積んだ文は再生される", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。", "二。"], VOICEVOX);
  await tick();
  speaker.stop();
  await tick();
  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。"]);

  speaker.enqueue(["三。"], VOICEVOX);
  await tick();
  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。", "pcm:三。"]);
});

test("再生中に stop して待たずに積んだ文も再生される", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  speaker.stop();
  speaker.enqueue(["二。"], VOICEVOX);
  await tick();

  expect(plays.map((p) => p.pcm)).toStrictEqual(["pcm:一。", "pcm:二。"]);
});

test("enqueue は、積んだ文を全部再生したら read で解決する", async () => {
  const { speaker, plays } = setup();

  const result = speaker.enqueue(["一。", "二。"], VOICEVOX);
  await tick();
  plays[0].done();
  await tick();
  plays[1].done();

  expect(await result).toBe("read");
});

test("enqueue は、合成に失敗するか再生できない文があれば failed で解決する", async () => {
  const unsynthesized = setup({ synthesize: async () => null });
  expect(await unsynthesized.speaker.enqueue(["一。"], VOICEVOX)).toBe(
    "failed",
  );

  const unplayable = setup();
  const result = unplayable.speaker.enqueue(["一。", "二。"], VOICEVOX);
  await tick();
  unplayable.plays[0].done(false);
  expect(await result).toBe("failed");
  expect(unplayable.linesOf("warn").length).toBe(1);
});

test("enqueue は、合成結果が空の文を飛ばす。全部が空なら silent で解決する", async () => {
  const synthesize = async (text: string) =>
    Buffer.from(text === "」" ? "" : text);
  const silent = setup({ synthesize });
  expect(await silent.speaker.enqueue(["」"], VOICEVOX)).toBe("silent");

  const mixed = setup({ synthesize });
  const result = mixed.speaker.enqueue(["一。", "」"], VOICEVOX);
  await tick();
  mixed.plays[0].done();
  expect(await result).toBe("read");
});

test("enqueue は、stop されたら渡した扱いで解決する。合成や再生の完了は待たない", async () => {
  const synthesizing = setup({ synthesize: () => new Promise(() => {}) });
  const first = synthesizing.speaker.enqueue(["一。"], VOICEVOX);
  const second = synthesizing.speaker.enqueue(["二。"], VOICEVOX);
  await tick();
  synthesizing.speaker.stop();
  expect(await Promise.all([first, second])).toStrictEqual([
    "stopped",
    "stopped",
  ]);

  const playing = setup();
  const result = playing.speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  playing.speaker.stop("failed");
  expect(await result).toBe("failed");
});
