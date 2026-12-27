// VC の操作のうち、@discordjs/voice と client の cache に触る部分。
import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  StreamType,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { Client } from "discord.js";
import type { Logger } from "../logging/logging.ts";
import { createPlayback } from "./playback.ts";
import type { VoiceDeps, VoicePlayerLike, VoiceStreamLike } from "./voice.ts";

// player を接続に繋ぎ、PCM の再生と停止を行う VoicePlayerLike にする。
export function createVoicePlayer(
  connection: Pick<VoiceConnection, "subscribe">,
  player: AudioPlayer,
  logger: Logger,
): VoicePlayerLike {
  const playback = createPlayback();
  player.on("error", (error) => {
    playback.fail();
    logger.error("VC の再生でエラーが起きた。", { err: error });
  });
  connection.subscribe(player);
  // 再生中の音声は、Idle になる (終わるか止められる) と解決する。
  player.on("stateChange", (_previous, next) => {
    if (next.status === AudioPlayerStatus.Playing) {
      playback.playing();
    } else if (next.status === AudioPlayerStatus.Idle) {
      playback.idle();
    }
  });
  return {
    play: (pcm) => {
      const played = playback.begin();
      try {
        player.play(
          createAudioResource(Readable.from([pcm], { objectMode: false }), {
            inputType: StreamType.Raw,
          }),
        );
      } catch (error) {
        logger.error("VC の再生を始められなかった。", { err: error });
        playback.fail();
        playback.idle();
      }
      return played;
    },
    halt: () => {
      player.stop(true);
    },
  };
}

// entersState を、ms の上限と signal の両方で打ち切れるようにする。entersState が受けるのは片方だけである。
// AbortSignal.timeout() は timer を消せないので使わない。
async function withTimeout(
  ms: number,
  signal: AbortSignal,
  wait: (signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ms);
  try {
    await wait(AbortSignal.any([signal, timeout.signal]));
  } finally {
    clearTimeout(timer);
    // race で負けた側の待ちの listener を外す。
    timeout.abort();
  }
}

export function discordVoiceAdapter(
  client: Client,
  guildId: string,
  logger: Logger,
): Pick<
  VoiceDeps,
  | "subscribe"
  | "createPlayer"
  | "userChannel"
  | "connect"
  | "waitReady"
  | "waitReconnect"
> & { botChannel: () => string | null } {
  return {
    // 800 ms の無音で stream が終わる。
    subscribe: (connection, userId) =>
      (connection as VoiceConnection).receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
      }) as unknown as VoiceStreamLike,
    // VoicePlayerLike は接続の Ready の後に 1 回だけ作る。接続の subscription は再接続の遷移で残る。
    createPlayer: (connection) =>
      createVoicePlayer(
        connection as VoiceConnection,
        createAudioPlayer(),
        logger,
      ),
    userChannel: (userId) =>
      client.guilds.cache.get(guildId)?.voiceStates.cache.get(userId)
        ?.channelId ?? null,
    botChannel: () =>
      client.guilds.cache.get(guildId)?.members.me?.voice.channelId ?? null,
    connect: (channelId) => {
      const guild = client.guilds.cache.get(guildId);
      if (guild === undefined) {
        throw new Error("ギルドが cache に無い。");
      }
      return joinVoiceChannel({
        channelId,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfMute: false,
        selfDeaf: false,
        debug: true,
      });
    },
    waitReady: (connection, signal) =>
      withTimeout(30_000, signal, (aborted) =>
        entersState(
          connection as VoiceConnection,
          VoiceConnectionStatus.Ready,
          aborted,
        ),
      ),
    waitReconnect: (connection, signal) =>
      withTimeout(5_000, signal, (aborted) =>
        Promise.race([
          entersState(
            connection as VoiceConnection,
            VoiceConnectionStatus.Signalling,
            aborted,
          ),
          entersState(
            connection as VoiceConnection,
            VoiceConnectionStatus.Connecting,
            aborted,
          ),
        ]),
      ),
  };
}
