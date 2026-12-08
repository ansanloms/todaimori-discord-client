import type { InputBridge } from "../bridge/input.ts";
import type { Poster } from "../discord/post.ts";
import { createSerialQueue } from "../discord/queue.ts";
import type { Utterance } from "../discord/voice.ts";
import type { Logger } from "../logger.ts";
import { isBoilerplate } from "./boilerplate.ts";
import { PCM_CHANNELS, PCM_SAMPLE_RATE } from "./opus.ts";
import { encodeWav } from "./wav.ts";

export type ListenerDeps = {
  logger: Logger;
  idPrefix: string;
  // Opus パケットを PCM (48 kHz・mono・s16le) に復号する。
  decode: (packets: Buffer[]) => Buffer;
  transcribe: (wav: Buffer) => Promise<string>;
  poster: Pick<Poster, "run">;
  bridge: Pick<InputBridge, "send">;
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
      const wav = encodeWav(
        deps.decode(utterance.packets),
        PCM_SAMPLE_RATE,
        PCM_CHANNELS,
      );
      const startedAt = Temporal.Now.instant().epochMilliseconds;
      const text = await deps.transcribe(wav);
      const sttMs = Temporal.Now.instant().epochMilliseconds - startedAt;
      if (text === "") {
        return;
      }
      if (isBoilerplate(text)) {
        logger.info("VC の聞き取りが定型文だったので捨てた。", {
          "todaimori.discord.user.id": userId,
          "todaimori.discord.channel.id": channelId,
          "todaimori.voice.stt_ms": sttMs,
          "todaimori.voice.text_length": text.length,
        });
        return;
      }
      logger.info("VC の発話を聞き取った。", {
        "todaimori.discord.user.id": userId,
        "todaimori.discord.channel.id": channelId,
        "todaimori.voice.stt_ms": sttMs,
        "todaimori.voice.text_length": text.length,
      });
      // VC のチャットの channel の ID は VC と同じ。
      await deps.poster.run(
        `${deps.idPrefix}:${channelId}`,
        channelId,
        (channel) => channel.send(`> ${text}`),
        "聞き取った文の投稿に失敗した。",
      );
      await deps.bridge.send({
        place: { kind: "channel", channelId },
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
