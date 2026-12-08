import type { Logger } from "../logger.ts";
import type { VoicevoxSettings } from "../settings/load.ts";
import { splitForSpeech } from "./speech.ts";

export type Speaker = {
  // 応答を文ごとに合成して順に再生する。重ねて呼ばれたら、前の分の後ろに並べる。voicevox はこの応答の全部の文に使う。
  speak(text: string, voicevox: VoicevoxSettings): void;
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
  // 今の世代で、並べた後まだ終わっていない speak の数。
  let active = 0;
  let tail: Promise<void> = Promise.resolve();

  // 合成は投げない前提だが、投げても先読みの Promise が未処理の rejection にならないようにする。
  const synthesize = (
    sentence: string,
    voicevox: VoicevoxSettings,
  ): Promise<Buffer> =>
    deps.synthesize(sentence, voicevox).catch((error: unknown) => {
      logger.warn("読み上げの合成に失敗した。", { err: error });
      return Buffer.alloc(0);
    });

  const run = async (
    sentences: string[],
    voicevox: VoicevoxSettings,
    mine: number,
  ): Promise<void> => {
    try {
      // 次の文の合成を、今の文の再生中に始める。再生は必ず元の順にする。
      let next =
        mine === generation ? synthesize(sentences[0], voicevox) : null;
      for (let i = 0; next !== null && i < sentences.length; i += 1) {
        const pcm = await next;
        if (mine !== generation) {
          return;
        }
        next =
          i + 1 < sentences.length
            ? synthesize(sentences[i + 1], voicevox)
            : null;
        if (pcm.length === 0) {
          continue;
        }
        try {
          await deps.play(pcm);
        } catch (error) {
          logger.warn("読み上げの再生に失敗した。", { err: error });
        }
        if (mine !== generation) {
          return;
        }
      }
    } finally {
      if (mine === generation) {
        active -= 1;
      }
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
      const mine = generation;
      active += 1;
      tail = tail.then(() => run(sentences, voicevox, mine));
    },
    stop: () => {
      const stopped = active > 0;
      active = 0;
      generation += 1;
      // 止めた側の処理の完了を待たず、次の speak がすぐ始まるようにする。止めた側は世代で抜ける。
      tail = Promise.resolve();
      deps.halt();
      if (stopped) {
        logger.info("VC の読み上げを止めた。");
      }
    },
  };
}
