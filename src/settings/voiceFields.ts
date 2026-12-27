import type { ChatSettings, SttSettings, VoicevoxSettings } from "./types.ts";

// parse は不正な値なら undefined を返し、message がその報告の文面になる。
type Field<V> = { parse: (value: unknown) => V | undefined; message: string };

export type Fields<T> = { [K in keyof T]: Field<T[K]> };

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export const STT_FIELDS: Fields<SttSettings> = {
  language: {
    parse: nonEmptyString,
    message: "stt.language は空でない文字列である必要がある。",
  },
  segmentOverrunSec: {
    parse: (value) => {
      const sec = finiteNumber(value);
      return sec !== undefined && sec >= 0 ? sec : undefined;
    },
    message: "stt.segmentOverrunSec は 0 以上の有限の数値である必要がある。",
  },
  boilerplates: {
    parse: (value) =>
      Array.isArray(value) &&
      value.every((v) => nonEmptyString(v) !== undefined)
        ? [...(value as string[])]
        : undefined,
    message: "stt.boilerplates は空でない文字列の配列である必要がある。",
  },
};

export const VOICEVOX_FIELDS: Fields<VoicevoxSettings> = {
  speaker: {
    parse: (value) =>
      typeof value === "number" && Number.isInteger(value) && value >= 0
        ? value
        : undefined,
    message: "voicevox.speaker は 0 以上の整数である必要がある。",
  },
  speedScale: {
    parse: finiteNumber,
    message: "voicevox.speedScale は有限の数値である必要がある。",
  },
  pitchScale: {
    parse: finiteNumber,
    message: "voicevox.pitchScale は有限の数値である必要がある。",
  },
  intonationScale: {
    parse: finiteNumber,
    message: "voicevox.intonationScale は有限の数値である必要がある。",
  },
};

function boolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export const CHAT_FIELDS: Fields<ChatSettings> = {
  transcript: {
    parse: boolean,
    message: "chat.transcript は真偽値である必要がある。",
  },
  response: {
    parse: boolean,
    message: "chat.response は真偽値である必要がある。",
  },
};
