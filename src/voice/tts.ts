import type { Logger } from "../logger.ts";
import type { VoicevoxSettings } from "../settings/load.ts";

const TIMEOUT_MS = 30_000;

// 再生の口 (opus encoder) が受ける PCM の形に揃える。
const SAMPLING_RATE = 48_000;

export type Tts = {
  // 48 kHz・2ch・s16le の PCM を返す。失敗したときは warn を出して空の Buffer を返す。投げない。
  synthesize(text: string, voicevox: VoicevoxSettings): Promise<Buffer>;
};

export type TtsOptions = {
  url: string;
  fetch: typeof globalThis.fetch;
  logger: Logger;
};

// RIFF の data チャンクの中身を取り出す。data の前に別のチャンクが入りうるので、先頭を決め打ちで飛ばさない。
// 長さが実際の残りを超える (ストリーム用に不定の値が入る) ときは、残りまでを返す。
function extractPcm(wav: Buffer): Buffer | null {
  if (
    wav.length < 12 ||
    wav.toString("latin1", 0, 4) !== "RIFF" ||
    wav.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("latin1", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "data") {
      return wav.subarray(start, Math.min(start + size, wav.length));
    }
    // チャンクは偶数バイトに揃う。
    offset = start + size + (size % 2);
  }
  return null;
}

// VOICEVOX ENGINE の POST /audio_query と POST /synthesis を呼ぶ。
export function createTts(options: TtsOptions): Tts {
  const { url, logger } = options;
  const base = url.endsWith("/") ? url : `${url}/`;

  return {
    synthesize: async (text, voicevox) => {
      try {
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const speaker = String(voicevox.speaker);
        const queryEndpoint = new URL("audio_query", base);
        queryEndpoint.search = new URLSearchParams({
          text,
          speaker,
        }).toString();
        const queryResponse = await options.fetch(queryEndpoint, {
          method: "POST",
          signal,
        });
        if (!queryResponse.ok) {
          logger.warn("TTS の audio_query が失敗を返した。", {
            "http.response.status_code": queryResponse.status,
          });
          return Buffer.alloc(0);
        }
        const query = (await queryResponse.json()) as Record<string, unknown>;
        if (voicevox.speedScale !== null) {
          query.speedScale = voicevox.speedScale;
        }
        if (voicevox.pitchScale !== null) {
          query.pitchScale = voicevox.pitchScale;
        }
        if (voicevox.intonationScale !== null) {
          query.intonationScale = voicevox.intonationScale;
        }
        query.prePhonemeLength = 0;
        query.postPhonemeLength = 0;
        query.outputSamplingRate = SAMPLING_RATE;
        query.outputStereo = true;
        const synthesisEndpoint = new URL("synthesis", base);
        synthesisEndpoint.search = new URLSearchParams({ speaker }).toString();
        const synthesisResponse = await options.fetch(synthesisEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(query),
          signal,
        });
        if (!synthesisResponse.ok) {
          logger.warn("TTS の synthesis が失敗を返した。", {
            "http.response.status_code": synthesisResponse.status,
          });
          return Buffer.alloc(0);
        }
        const wav = Buffer.from(await synthesisResponse.arrayBuffer());
        const pcm = extractPcm(wav);
        if (pcm === null) {
          logger.warn("TTS の応答から data チャンクを取り出せなかった。");
          return Buffer.alloc(0);
        }
        return pcm;
      } catch (error) {
        logger.warn("TTS の呼び出しに失敗した。", { err: error });
        return Buffer.alloc(0);
      }
    },
  };
}
