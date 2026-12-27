// VC への出入り・聞き取り・読み上げの組み立て。
import type { InputBridge } from "./bridge/input.ts";
import type { Config } from "./config.ts";
import type { createBot } from "./discord/bot.ts";
import type { Poster } from "./discord/post.ts";
import { createVoice } from "./discord/voice.ts";
import { createVoiceFollow } from "./discord/voice-follow.ts";
import { discordVoiceAdapter } from "./discord/voiceAdapter.ts";
import type { Logger } from "./logging/logging.ts";
import { resolveVoice } from "./settings/resolve.ts";
import type { SettingsStore } from "./settingsSync.ts";
import { createListener } from "./voice/listen.ts";
import { decodeOpus } from "./voice/opus.ts";
import { createResponder, endReading } from "./voice/respond.ts";
import { createSpeaker } from "./voice/speak.ts";
import { createStt } from "./voice/stt.ts";
import { createTts } from "./voice/tts.ts";

export function createVoiceWiring(options: {
  config: Pick<
    Config,
    "guildId" | "userIds" | "idPrefix" | "sttUrl" | "ttsUrl"
  >;
  logger: Logger;
  client: ReturnType<typeof createBot>;
  store: SettingsStore;
  poster: Poster;
  bridge: InputBridge;
}) {
  const { config, logger, client, store, poster, bridge } = options;
  // 応答の読み上げの、message ごとの状態。止めたことを伝える先でもあるので、voice より先に作る。
  const responder = createResponder();
  const adapter = discordVoiceAdapter(client, config.guildId, logger);
  const voice = createVoice({
    ...adapter,
    logger,
    userIds: config.userIds,
    // listener は後で作るので遅延参照する。
    onUtterance: (utterance) => onUtterance(utterance),
    // speaker は後で作るので遅延参照する。
    onPlaybackEnded: (ready) => endReading(speaker, responder, ready),
  });
  const voiceFollow = createVoiceFollow({
    logger,
    autoJoin: (channelId) =>
      resolveVoice(store.current().conversations, channelId).autoJoin,
    userIds: config.userIds,
    userChannel: adapter.userChannel,
    botChannel: adapter.botChannel,
    join: (userId) => voice.join(userId),
    leave: () => voice.leave(),
  });
  const syncVoice = () => {
    voiceFollow.sync().catch((error: unknown) => {
      logger.error("VC への出入りを揃えられなかった。", { err: error });
    });
  };
  // STT の URL が無ければ、発話を受信のログだけで捨てる。
  const onUtterance =
    config.sttUrl === null
      ? () => {}
      : createListener({
          logger,
          idPrefix: config.idPrefix,
          decode: decodeOpus,
          transcribe: createStt({
            url: config.sttUrl,
            fetch: globalThis.fetch,
            logger,
          }).transcribe,
          voiceSettings: (channelId) => {
            const { stt, chat } = resolveVoice(
              store.current().conversations,
              channelId,
            );
            return { ...stt, postTranscript: chat.transcript };
          },
          poster,
          bridge,
          // 聞き取れた発話で読み上げを止める。speaker は後で作るので遅延参照する。
          onHeard: () => {
            speaker?.stop();
            responder.stopped();
          },
        });
  // TTS の URL が無ければ、応答を読み上げない。
  const speaker =
    config.ttsUrl === null
      ? null
      : (() => {
          const tts = createTts({
            url: config.ttsUrl,
            fetch: globalThis.fetch,
            logger,
          });
          return createSpeaker({
            logger,
            synthesize: (text, voicevox) => tts.synthesize(text, voicevox),
            play: (pcm) => voice.play(pcm),
            halt: () => voice.halt(),
          });
        })();
  return { voice, voiceFollow, syncVoice, responder, speaker };
}

export type VoiceWiring = ReturnType<typeof createVoiceWiring>;
