import OpusScript from "opusscript";

export const PCM_SAMPLE_RATE = 48000;
export const PCM_CHANNELS = 1;

// Opus パケットを 48 kHz・mono の PCM (s16le) に復号する。復号に失敗したパケットは飛ばす。
// decoder は呼び出しごとに作って解放する。共有すると音声が壊れ、解放しないと WASM のメモリが漏れる。
export function decodeOpus(packets: Buffer[]): Buffer {
  const decoder = new OpusScript(
    PCM_SAMPLE_RATE,
    PCM_CHANNELS,
    OpusScript.Application.AUDIO,
  );
  try {
    const chunks: Buffer[] = [];
    for (const packet of packets) {
      try {
        chunks.push(decoder.decode(packet));
      } catch {
        // 飛ばす。
      }
    }
    return Buffer.concat(chunks);
  } finally {
    decoder.delete();
  }
}
