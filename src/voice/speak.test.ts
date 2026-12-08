import assert from "node:assert/strict";
import { test } from "node:test";
import { collectingLogger } from "../testing/logs.ts";
import { createSpeaker } from "./speak.ts";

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
  const plays: { pcm: string; done: () => void }[] = [];
  let halts = 0;
  const speaker = createSpeaker({
    logger,
    synthesize: async (text) => {
      synthesized.push(text);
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
  return { speaker, synthesized, plays, halts: () => halts, byLevel };
}

test("文ごとに元の順で再生し、次の文は再生中に合成を始める", async () => {
  const { speaker, synthesized, plays } = setup();

  speaker.speak("一。二。三。");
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

  speaker.speak("一。二。三。");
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

  speaker.speak("一。");
  speaker.speak("二。");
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

  speaker.speak("一。二。");
  speaker.speak("三。");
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

  speaker.speak("一。");
  await tick();
  speaker.stop();
  gate.resolve(Buffer.from("遅れた"));
  await tick();

  assert.equal(plays.length, 0);
});

test("stop の後の speak は再生される", async () => {
  const { speaker, plays } = setup();

  speaker.speak("一。");
  await tick();
  speaker.stop();
  speaker.speak("二。");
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

  speaker.speak("秘密の文。");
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

  speaker.speak("https://example.com");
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

  speaker.speak("古い。");
  await tick();
  speaker.stop();
  speaker.speak("新しい。");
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
