import type { Logger } from "../logger.ts";
import type { VoicevoxSettings } from "../settings/load.ts";
import { splitForSpeech } from "./speech.ts";

export type Speaker = {
  // 応答を文ごとに合成して順に再生する。重ねて呼ばれたら、前の分の後ろに並べる。voicevox はこの応答の全部の文に使う。
  speak(text: string, voicevox: VoicevoxSettings): void;
  // 完成した文を、待ちの末尾に積む。voicevox は積んだ文に使う。ログは出さない。
  enqueue(sentences: string[], voicevox: VoicevoxSettings): void;
  // 再生を止め、待ちを捨てる。
  stop(): void;
};

export type SpeakerDeps = {
  logger: Logger;
  // 失敗や空の結果は空の Buffer で返す。
  synthesize: (text: string, voicevox: VoicevoxSettings) => Promise<Buffer>;
  // 1 つの音声の再生が終わるか止められたら解決する。
  play: (pcm: Buffer) => Promise<void>;
  // 再生中の音声を止める。
  halt: () => void;
};

export function createSpeaker(deps: SpeakerDeps): Speaker {
  const { logger } = deps;
  // stop のたびに進める。止める前に始まった処理は、世代が変わったら何もせず終わる。
  let generation = 0;
  // 待ちの文。積んだ単位に関係なく 1 本で、先頭から順に取り出す。
  type Item = {
    sentence: string;
    voicevox: VoicevoxSettings;
    // 合成を始めていれば、その結果。
    pcm: Promise<Buffer> | null;
  };
  let queue: Item[] = [];
  // 今の世代で、取り出した文を処理するループが動いているか。
  let pumping = false;
  // 今の文の合成が終わり、次の 1 文の合成を始めてよいか。
  let canPrefetch = false;

  // 合成は投げない前提だが、投げても先読みの Promise が未処理の rejection にならないようにする。
  const synthesize = (item: Item): Promise<Buffer> =>
    (item.pcm ??= deps
      .synthesize(item.sentence, item.voicevox)
      .catch((error: unknown) => {
        logger.warn("読み上げの合成に失敗した。", { err: error });
        return Buffer.alloc(0);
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
        if (pcm.length === 0) {
          continue;
        }
        try {
          await deps.play(pcm);
        } catch (error) {
          logger.warn("読み上げの再生に失敗した。", { err: error });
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
      return;
    }
    for (const sentence of sentences) {
      queue.push({ sentence, voicevox, pcm: null });
    }
    if (pumping) {
      prefetch();
    } else {
      pumping = true;
      void pump(generation);
    }
  };

  return {
    speak: (text, voicevox) => {
      const sentences = splitForSpeech(text);
      if (sentences.length === 0) {
        return;
      }
      logger.info("VC で応答の読み上げを始めた。", {
        "todaimori.voice.sentence_count": sentences.length,
      });
      enqueue(sentences, voicevox);
    },
    enqueue,
    stop: () => {
      const stopped = pumping || queue.length > 0;
      pumping = false;
      canPrefetch = false;
      generation += 1;
      queue = [];
      deps.halt();
      if (stopped) {
        logger.info("VC の読み上げを止めた。");
      }
    },
  };
}
