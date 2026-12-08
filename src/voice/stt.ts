import type { Logger } from "../logger.ts";

const TIMEOUT_MS = 30_000;

export type Transcript = {
  // trim 済み。失敗と無音は ""。
  text: string;
  // 応答の duration。数値でなければ 0。
  durationSec: number;
  // segments の end の最大値。segment が無ければ 0。
  segmentEndSec: number;
  // segments の avg_logprob の最小値。segment が無ければ null。
  avgLogprob: number | null;
};

const FAILED: Transcript = {
  text: "",
  durationSec: 0,
  segmentEndSec: 0,
  avgLogprob: null,
};

export type Stt = {
  // 失敗したときは warn を出して text が空の結果を返す。投げない。
  transcribe(wav: Buffer): Promise<Transcript>;
};

export type SttOptions = {
  url: string;
  // 要求のたびに引く。設定の再読込を次の発話から効かせるため。
  language: () => string;
  fetch: typeof globalThis.fetch;
  logger: Logger;
};

// Whisper Asr Webservice の POST /asr を呼ぶ。
// vad_filter を付けるのは、OpenAI 互換の /v1/audio/transcriptions が
// 無音や雑音に定型文 (「ご視聴ありがとうございました」等) を返すため。
export function createStt(options: SttOptions): Stt {
  const { url, logger } = options;
  const base = new URL("asr", url.endsWith("/") ? url : `${url}/`);

  return {
    transcribe: async (wav) => {
      try {
        const endpoint = new URL(base);
        endpoint.search = new URLSearchParams({
          language: options.language(),
          output: "json",
          vad_filter: "true",
          encode: "true",
        }).toString();
        const form = new FormData();
        form.set("audio_file", new Blob([new Uint8Array(wav)]), "speech.wav");
        const response = await options.fetch(endpoint, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) {
          logger.warn("STT が失敗を返した。", {
            "http.response.status_code": response.status,
          });
          return { ...FAILED };
        }
        const body = (await response.json()) as {
          text?: unknown;
          duration?: unknown;
          segments?: unknown;
        };
        let segmentEndSec = 0;
        let avgLogprob: number | null = null;
        if (Array.isArray(body.segments)) {
          for (const segment of body.segments as unknown[]) {
            if (typeof segment !== "object" || segment === null) {
              continue;
            }
            const { end, avg_logprob: logprob } = segment as {
              end?: unknown;
              avg_logprob?: unknown;
            };
            if (typeof end === "number") {
              segmentEndSec = Math.max(segmentEndSec, end);
            }
            if (typeof logprob === "number") {
              avgLogprob =
                avgLogprob === null ? logprob : Math.min(avgLogprob, logprob);
            }
          }
        }
        return {
          text: typeof body.text === "string" ? body.text.trim() : "",
          durationSec: typeof body.duration === "number" ? body.duration : 0,
          segmentEndSec,
          avgLogprob,
        };
      } catch (error) {
        logger.warn("STT の呼び出しに失敗した。", { err: error });
        return { ...FAILED };
      }
    },
  };
}
