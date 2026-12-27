import type { Logger } from "../logging/logging.ts";
import type { VoicevoxSettings } from "../settings/load.ts";

// enqueue 1 回分の結果。failed は読めない文があった、silent は発音するものが無かった。
export type Reading = "read" | "silent" | "failed" | "stopped";

export type Speaker = {
  // 完成した文を、待ちの末尾に積む。voicevox は積んだ文に使う。
  // 合成か再生ができない文が出た時点で failed、それ以外は全部の文が終わるか stop されたら解決する。reject しない。
  enqueue(sentences: string[], voicevox: VoicevoxSettings): Promise<Reading>;
  // 再生を止め、待ちを捨てる。reading は結果が決まっていない分の扱い。
  stop(reading?: "stopped" | "failed"): void;
};

export type SpeakerDeps = {
  logger: Logger;
  // 失敗は null、発音するものが無ければ空の Buffer で返す。
  synthesize: (
    text: string,
    voicevox: VoicevoxSettings,
  ) => Promise<Buffer | null>;
  // 1 つの音声の再生が終わるか止められたら解決する。再生できなかったら false。
  play: (pcm: Buffer) => Promise<boolean>;
  // 再生中の音声を止める。
  halt: () => void;
};

export function createSpeaker(deps: SpeakerDeps): Speaker {
  const { logger } = deps;
  // stop のたびに進める。止める前に始まった処理は、世代が変わったら何もせず終わる。
  let generation = 0;
  // enqueue 1 回分。
  type Batch = {
    remaining: number;
    // 1 文でも再生したか。
    played: boolean;
    settle: (reading: Reading) => void;
  };
  // 結果がまだ決まっていない分。
  const batches = new Set<Batch>();
  const settle = (batch: Batch, reading: Reading) => {
    batches.delete(batch);
    batch.settle(reading);
  };
  // 待ちの文。積んだ単位に関係なく 1 本で、先頭から順に取り出す。
  type Item = {
    sentence: string;
    voicevox: VoicevoxSettings;
    batch: Batch;
    // 合成を始めていれば、その結果。
    pcm: Promise<Buffer | null> | null;
  };
  let queue: Item[] = [];
  // 今の世代で、取り出した文を処理するループが動いているか。
  let pumping = false;
  // 今の文の合成が終わり、次の 1 文の合成を始めてよいか。
  let canPrefetch = false;

  // 合成は投げない前提だが、投げても先読みの Promise が未処理の rejection にならないようにする。
  const synthesize = (item: Item): Promise<Buffer | null> =>
    (item.pcm ??= deps
      .synthesize(item.sentence, item.voicevox)
      .catch((error: unknown) => {
        logger.warn("読み上げの合成に失敗した。", { err: error });
        return null;
      }));

  // 待ちの先頭の合成を始める。今の文は 1 文だけ先行させる。
  const prefetch = () => {
    if (canPrefetch && queue.length > 0) {
      void synthesize(queue[0]);
    }
  };

  const pump = async (mine: number): Promise<void> => {
    try {
      while (mine === generation) {
        const item = queue.shift();
        if (item === undefined) {
          return;
        }
        canPrefetch = false;
        const pcm = await synthesize(item);
        if (mine !== generation) {
          return;
        }
        // 次の文の合成を、今の文の再生中に始める。再生は必ず元の順にする。
        canPrefetch = true;
        prefetch();
        if (pcm === null) {
          settle(item.batch, "failed");
          continue;
        }
        if (pcm.length > 0) {
          let played = false;
          try {
            played = await deps.play(pcm);
            if (!played && mine === generation) {
              logger.warn("読み上げを再生できなかった。");
            }
          } catch (error) {
            logger.warn("読み上げの再生に失敗した。", { err: error });
          }
          if (mine !== generation) {
            return;
          }
          if (!played) {
            settle(item.batch, "failed");
            continue;
          }
          item.batch.played = true;
        }
        item.batch.remaining -= 1;
        if (item.batch.remaining === 0) {
          settle(item.batch, item.batch.played ? "read" : "silent");
        }
      }
    } finally {
      if (mine === generation) {
        pumping = false;
        canPrefetch = false;
      }
    }
  };

  const enqueue = (sentences: string[], voicevox: VoicevoxSettings) => {
    if (sentences.length === 0) {
      return Promise.resolve("silent" as const);
    }
    const { promise, resolve } = Promise.withResolvers<Reading>();
    const batch: Batch = {
      remaining: sentences.length,
      played: false,
      settle: resolve,
    };
    batches.add(batch);
    for (const sentence of sentences) {
      queue.push({ sentence, voicevox, batch, pcm: null });
    }
    if (pumping) {
      prefetch();
    } else {
      pumping = true;
      void pump(generation);
    }
    return promise;
  };

  return {
    enqueue,
    stop: (reading = "stopped") => {
      const stopped = pumping || queue.length > 0;
      pumping = false;
      canPrefetch = false;
      generation += 1;
      queue = [];
      for (const batch of batches) {
        settle(batch, reading);
      }
      deps.halt();
      if (stopped) {
        logger.info("VC の読み上げを止めた。");
      }
    },
  };
}
