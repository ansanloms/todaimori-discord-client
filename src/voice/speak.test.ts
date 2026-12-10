import assert from "node:assert/strict";
import { test } from "node:test";
import { collectingLogger } from "../testing/logs.ts";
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
  options: { synthesize?: (text: string) => Promise<Buffer> } = {},
) {
  const { logger, byLevel } = collectingLogger();
  const synthesized: string[] = [];
  const voicevoxes: VoicevoxSettings[] = [];
  const plays: { pcm: string; done: () => void }[] = [];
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
      const gate = deferred<void>();
      plays.push({ pcm: pcm.toString(), done: () => gate.resolve() });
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
    byLevel,
  };
}

test("応答の全部の文を、speak に渡した voicevox で合成する", async () => {
  const { speaker, voicevoxes, plays } = setup();
  const first = { ...VOICEVOX, speaker: 8 };
  const second = { ...VOICEVOX, speaker: 1 };

  speaker.speak("一。二。", first);
  speaker.speak("三。", second);
  await tick();
  plays[0].done();
  await tick();
  plays[1].done();
  await tick();

  assert.deepEqual(voicevoxes, [first, first, second]);
});

test("文ごとに元の順で再生し、次の文は再生中に合成を始める", async () => {
  const { speaker, synthesized, plays } = setup();

  speaker.speak("一。二。三。", VOICEVOX);
  await tick();
  assert.deepEqual(synthesized, ["一。", "二。"]);
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。"],
  );

  plays[0].done();
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。"],
  );
  assert.deepEqual(synthesized, ["一。", "二。", "三。"]);

  plays[1].done();
  await tick();
  plays[2].done();
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。", "pcm:三。"],
  );
});

test("合成の結果が空の文は飛ばす", async () => {
  const { speaker, plays } = setup({
    synthesize: async (text) =>
      text === "二。" ? Buffer.alloc(0) : Buffer.from(text),
  });

  speaker.speak("一。二。三。", VOICEVOX);
  await tick();
  plays[0].done();
  await tick();

  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["一。", "三。"],
  );
});

test("重ねて呼ばれた speak は前の分の後ろに並ぶ", async () => {
  const { speaker, plays } = setup();

  speaker.speak("一。", VOICEVOX);
  speaker.speak("二。", VOICEVOX);
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。"],
  );

  plays[0].done();
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。"],
  );
});

test("stop は halt を呼び、残りと並んでいる分を再生しない", async () => {
  const { speaker, plays, halts, byLevel } = setup();

  speaker.speak("一。二。", VOICEVOX);
  speaker.speak("三。", VOICEVOX);
  await tick();
  speaker.stop();
  await tick();

  assert.equal(halts(), 1);
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。"],
  );
  assert.equal(byLevel("INFO").length, 3);
});

test("stop の前に始まった合成が終わっても再生しない", async () => {
  const gate = deferred<Buffer>();
  const { speaker, plays } = setup({ synthesize: () => gate.promise });

  speaker.speak("一。", VOICEVOX);
  await tick();
  speaker.stop();
  gate.resolve(Buffer.from("遅れた"));
  await tick();

  assert.equal(plays.length, 0);
});

test("stop の後の speak は再生される", async () => {
  const { speaker, plays } = setup();

  speaker.speak("一。", VOICEVOX);
  await tick();
  speaker.stop();
  speaker.speak("二。", VOICEVOX);
  await tick();

  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。"],
  );
});

test("止めるものが無い stop は止めたログを出さない。文そのものはログに出さない", async () => {
  const { speaker, plays, byLevel } = setup();

  speaker.stop();
  assert.equal(byLevel("INFO").length, 0);

  speaker.speak("秘密の文。", VOICEVOX);
  await tick();
  plays[0].done();
  await tick();
  speaker.stop();

  const infos = byLevel("INFO");
  assert.equal(infos.length, 1);
  assert.ok(!JSON.stringify(infos).includes("秘密"));
});

test("読む文が無ければ何もしない", async () => {
  const { speaker, synthesized, byLevel } = setup();

  speaker.speak("https://example.com", VOICEVOX);
  await tick();

  assert.equal(synthesized.length, 0);
  assert.equal(byLevel("INFO").length, 0);
});

test("合成が返らないまま stop しても、次の speak は古い合成の完了を待たずに始まる", async () => {
  const stuck = deferred<Buffer>();
  const { speaker, synthesized, plays } = setup({
    synthesize: (text) =>
      text === "古い。" ? stuck.promise : Promise.resolve(Buffer.from(text)),
  });

  speaker.speak("古い。", VOICEVOX);
  await tick();
  speaker.stop();
  speaker.speak("新しい。", VOICEVOX);
  await tick();
  assert.deepEqual(synthesized, ["古い。", "新しい。"]);
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["新しい。"],
  );

  // 古い合成が返っても再生しない。
  stuck.resolve(Buffer.from("古い。"));
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["新しい。"],
  );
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

  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。", "pcm:三。"],
  );
});

test("再生中に積んだ文の合成は、再生の終わりを待たずに始まる", async () => {
  const { speaker, synthesized, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  assert.deepEqual(synthesized, ["一。"]);

  speaker.enqueue(["二。", "三。"], VOICEVOX);
  await tick();
  assert.deepEqual(synthesized, ["一。", "二。"]);
  assert.equal(plays.length, 1);
});

test("待ちが空になった後に積んでも再生される", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。"], VOICEVOX);
  await tick();
  plays[0].done();
  await tick();
  speaker.enqueue(["二。"], VOICEVOX);
  await tick();

  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:二。"],
  );
});

test("enqueue の後の stop は待ちを捨て、その後に積んだ文は再生される", async () => {
  const { speaker, plays } = setup();

  speaker.enqueue(["一。", "二。"], VOICEVOX);
  await tick();
  speaker.stop();
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。"],
  );

  speaker.enqueue(["三。"], VOICEVOX);
  await tick();
  assert.deepEqual(
    plays.map((p) => p.pcm),
    ["pcm:一。", "pcm:三。"],
  );
});
