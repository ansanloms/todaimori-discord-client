import type { Logger } from "../logger.ts";

const TIMEOUT_MS = 30_000;

export type Stt = {
  // 失敗したときは warn を出して空文字を返す。投げない。
  transcribe(wav: Buffer): Promise<string>;
};

export type SttOptions = {
  url: string;
  fetch: typeof globalThis.fetch;
  logger: Logger;
};

// Whisper Asr Webservice の POST /asr を呼ぶ。
// vad_filter を付けるのは、OpenAI 互換の /v1/audio/transcriptions が
// 無音や雑音に定型文 (「ご視聴ありがとうございました」等) を返すため。
export function createStt(options: SttOptions): Stt {
  const { url, logger } = options;
  const endpoint = new URL("asr", url.endsWith("/") ? url : `${url}/`);
  endpoint.search = new URLSearchParams({
    language: "ja",
    output: "json",
    vad_filter: "true",
    encode: "true",
  }).toString();

  return {
    transcribe: async (wav) => {
      try {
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
          return "";
        }
        const body = (await response.json()) as { text?: unknown };
        return typeof body.text === "string" ? body.text.trim() : "";
      } catch (error) {
        logger.warn("STT の呼び出しに失敗した。", { err: error });
        return "";
      }
    },
  };
}
