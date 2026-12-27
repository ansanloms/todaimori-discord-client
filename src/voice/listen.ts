import type { InputBridge } from "../bridge/input.ts";
import type { Poster } from "../discord/post.ts";
import { createSerialQueue } from "../discord/queue.ts";
import type { Utterance } from "../discord/voice.ts";
import type { LogAttributes, Logger } from "../logging/logging.ts";
import { isBoilerplate } from "./boilerplate.ts";
import { PCM_CHANNELS, PCM_SAMPLE_RATE } from "./opus.ts";
import type { Transcript } from "./stt.ts";
import { encodeWav } from "./wav.ts";

export type ListenSettings = {
  language: string;
  segmentOverrunSec: number;
  boilerplates: readonly string[];
  // false なら、聞き取った文を VC のチャットに投稿しない (会話への入力はする)。
  postTranscript: boolean;
};

export type ListenerDeps = {
  logger: Logger;
  idPrefix: string;
  // Opus パケットを PCM (48 kHz・mono・s16le) に復号する。
  decode: (packets: Buffer[]) => Buffer;
  transcribe: (wav: Buffer, language: string) => Promise<Transcript>;
  // 発話の VC の設定。設定の再読込を次の発話から効かせるため、発話のたびに 1 回だけ引く。
  voiceSettings: (channelId: string) => ListenSettings;
  poster: Pick<Poster, "run">;
  bridge: Pick<InputBridge, "send">;
  // 聞き取りの足切りをすべて通ったときに、投稿と会話への入力より前に呼ぶ。再生の割り込みに使う。同期で返す。
  onHeard: () => void;
};

// 発話を届いた順に 1 つずつ、復号 → STT → VC のチャットへ投稿 → 会話へ入力、と処理する。
export function createListener(
  deps: ListenerDeps,
): (utterance: Utterance) => void {
  const { logger } = deps;
  const queue = createSerialQueue();

  const handle = async (utterance: Utterance): Promise<void> => {
    const { userId, channelId } = utterance;
    try {
      const voice = deps.voiceSettings(channelId);
      const wav = encodeWav(
        deps.decode(utterance.packets),
        PCM_SAMPLE_RATE,
        PCM_CHANNELS,
      );
      const startedAt = Temporal.Now.instant().epochMilliseconds;
      const { text, durationSec, segmentEndSec, avgLogprob } =
        await deps.transcribe(wav, voice.language);
      const sttMs = Temporal.Now.instant().epochMilliseconds - startedAt;
      if (text === "") {
        return;
      }
      const attributes: LogAttributes = {
        "todaimori.discord.user.id": userId,
        "todaimori.discord.channel.id": channelId,
        "todaimori.voice.stt_ms": sttMs,
        "todaimori.voice.text_length": text.length,
        "todaimori.voice.duration_ms": Math.round(durationSec * 1000),
        "todaimori.voice.segment_end_ms": Math.round(segmentEndSec * 1000),
        ...(avgLogprob === null
          ? {}
          : { "todaimori.voice.avg_logprob": avgLogprob }),
      };
      // 2026-12-08 の実測では、幻聴の segment は 1 秒の音声に対して end が 30 秒だった。
      // 本物の発話は end が音声の長さに収まっていたので、超えた分は幻聴として捨てる。
      if (segmentEndSec > durationSec + voice.segmentOverrunSec) {
        logger.info("VC の聞き取りを幻聴と判定して捨てた。", attributes);
        return;
      }
      if (isBoilerplate(text, voice.boilerplates)) {
        logger.info("VC の聞き取りが定型文だったので捨てた。", attributes);
        return;
      }
      logger.info("VC の発話を聞き取った。", attributes);
      deps.onHeard();
      // VC のチャットの channel の ID は VC と同じ。
      if (voice.postTranscript) {
        await deps.poster.run(
          `${deps.idPrefix}:${channelId}`,
          channelId,
          (channel) => channel.send(`> ${text}`),
          "聞き取った文の投稿に失敗した。",
        );
      }
      await deps.bridge.send({
        place: { kind: "channel", channelId, voice: true },
        messageId: `voice-${userId}-${Temporal.Now.instant().epochMilliseconds}`,
        authorId: userId,
        text,
        mentioned: true,
        attachments: [],
      });
    } catch (error) {
      logger.error("VC の発話の処理に失敗した。", {
        err: error,
        "todaimori.discord.user.id": userId,
        "todaimori.discord.channel.id": channelId,
      });
    }
  };

  return (utterance) => {
    queue.push("voice", () => handle(utterance));
  };
}
