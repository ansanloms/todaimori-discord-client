import type { Logger } from "../logging/logging.ts";
import { createSerial } from "../serial.ts";

// 使うメンバだけの構造型。@discordjs/voice の VoiceConnection はこれを満たす。
export type VoiceConnectionLike = {
  state: { status: string };
  joinConfig: { channelId: string | null };
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "disconnected", listener: () => void): unknown;
  on(event: "debug", listener: (message: string) => void): unknown;
  receiver: {
    speaking: {
      on(event: "start" | "end", listener: (userId: string) => void): unknown;
    };
  };
  destroy(): void;
};

// 1 つの接続に付く再生の口。
export type VoicePlayerLike = {
  // PCM (48 kHz・2ch・s16le) を再生する。再生が終わるか halt で止められたら解決する。再生できなかったら false。
  play(pcm: Buffer): Promise<boolean>;
  // 再生中の音声を止める。
  halt(): void;
};

export type VoiceStreamLike = {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  destroy(): unknown;
};

// 無音で区切った 1 回の発話。
export type Utterance = {
  userId: string;
  channelId: string;
  // Opus パケット。
  packets: Buffer[];
  durationMs: number;
};

// 20 ms のパケット 25 個 (500 ms) 未満の発話は渡さない。
const MIN_UTTERANCE_PACKETS = 25;
// 1500 個 (30 秒) に達したら stream を閉じ、そこまでを 1 発話にする。
const MAX_UTTERANCE_PACKETS = 1500;

export type JoinResult = "joined" | "not_in_voice" | "failed";
export type LeaveResult = "left" | "not_joined";

export type VoiceDeps = {
  logger: Logger;
  // 発話を受け取る許可ユーザ。
  userIds: readonly string[];
  // 発話用の stream を開く。無音が続くと stream が終わる。
  subscribe: (
    connection: VoiceConnectionLike,
    userId: string,
  ) => VoiceStreamLike;
  // 許可ユーザの発話。同期で返す。
  onUtterance: (utterance: Utterance) => void;
  // 接続の再生を止めた (接続を壊すとき、壊れた接続を拾ったとき)。待ちの読み上げを捨てるのに使う。同期で返す。
  // ready は、その接続に再生の口を付けた後かどうか。
  onPlaybackEnded?: (ready: boolean) => void;
  // 接続に再生の口を付ける。Ready になった後に 1 回だけ呼ぶ。接続が destroy されれば口も使えなくなる。
  createPlayer: (connection: VoiceConnectionLike) => VoicePlayerLike;
  // 実行者がいる VC の ID。いなければ null。
  userChannel: (userId: string) => string | null;
  connect: (channelId: string) => VoiceConnectionLike;
  // Ready になるまで待つ。ならないか、signal が abort されれば reject する。
  waitReady: (
    connection: VoiceConnectionLike,
    signal: AbortSignal,
  ) => Promise<void>;
  // Signalling か Connecting へ遷移するまで待つ。遷移しないか、signal が abort されれば reject する。
  waitReconnect: (
    connection: VoiceConnectionLike,
    signal: AbortSignal,
  ) => Promise<void>;
};

export type Voice = {
  join: (userId: string) => Promise<JoinResult>;
  leave: () => Promise<LeaveResult>;
  // bot が VC にいないか Ready 前なら、すぐ false で解決する。
  play: (pcm: Buffer) => Promise<boolean>;
  // 再生中の音声を止める。
  halt: () => void;
  // bot が今いる VC の ID。いなければ null。
  currentChannelId: () => string | null;
  // 終了処理用。進行中の join を待たずに、接続があれば閉じる。以後の join は接続せず、進行中の join とともに解決しない。
  destroy: () => Promise<void>;
};

// 接続は 1 つだけ持つ。join と leave は待ち行列 1 本で直列にし、入っている最中の次の操作で接続が二重に残らないようにする。
export function createVoice(deps: VoiceDeps): Voice {
  const { logger } = deps;
  let current: { channelId: string; connection: VoiceConnectionLike } | null =
    null;
  const serial = createSerial();
  // Ready になった接続の再生の口。
  const players = new WeakMap<VoiceConnectionLike, VoicePlayerLike>();
  // destroy() で abort し、接続の遷移の待ちを打ち切る。待ちの timer が残ると、process の終了が遅れる。
  const closing = new AbortController();
  // 終了で打ち切った join が返す。結果を返すと、呼び出し元が Discord への返信やログに失敗として出すので、解決しない。
  const abandoned = new Promise<never>(() => {});

  // 許可ユーザの発話を stream 1 本ごとに貯め、終わったら 1 発話として渡す。
  // 受信の行の数が 0 は、届いたが復号できなかった発話を表す (DAVE の復号の失敗は stream に流れない)。
  // 復号できたパケットが無い stream は AfterSilence でも終わらないので、speaking の end で閉じる。
  const receive = (
    connection: VoiceConnectionLike,
    channelId: string,
  ): void => {
    const active = new Map<string, { finish: () => void; empty: () => void }>();
    connection.receiver.speaking.on("start", (speakerId) => {
      if (!deps.userIds.includes(speakerId)) {
        return;
      }
      if (active.has(speakerId)) {
        return;
      }
      const packets: Buffer[] = [];
      let errors = 0;
      let done = false;
      const startedAt = Temporal.Now.instant().epochMilliseconds;
      const stream = deps.subscribe(connection, speakerId);
      const finish = (): void => {
        if (done) {
          return;
        }
        done = true;
        active.delete(speakerId);
        const durationMs = Temporal.Now.instant().epochMilliseconds - startedAt;
        logger.info("VC の発話を受信した。", {
          "todaimori.discord.user.id": speakerId,
          "todaimori.discord.channel.id": channelId,
          "todaimori.voice.packet_count": packets.length,
          "todaimori.voice.error_count": errors,
          "todaimori.voice.speaking_ms": durationMs,
        });
        // 終了で接続を閉じると発話が途中で切れるので、入力にしない。
        if (
          !closing.signal.aborted &&
          packets.length >= MIN_UTTERANCE_PACKETS
        ) {
          deps.onUtterance({
            userId: speakerId,
            channelId,
            packets,
            durationMs,
          });
        }
      };
      active.set(speakerId, {
        finish,
        empty: () => {
          if (packets.length === 0) {
            stream.destroy();
            finish();
          }
        },
      });
      stream.on("data", (chunk) => {
        if (done) {
          return;
        }
        packets.push(chunk);
        if (packets.length >= MAX_UTTERANCE_PACKETS) {
          stream.destroy();
          finish();
        }
      });
      stream.on("error", (error) => {
        errors += 1;
        logger.error("VC の受信でエラーが起きた。", {
          err: error,
          "todaimori.discord.user.id": speakerId,
          "todaimori.discord.channel.id": channelId,
        });
      });
      stream.on("end", finish);
      stream.on("close", finish);
    });
    connection.receiver.speaking.on("end", (speakerId) => {
      active.get(speakerId)?.empty();
    });
  };

  // destroyed の接続の destroy() は throw するので、状態を見てから呼ぶ。
  // 再生は接続より先に止める。destroy しても player は止まらない。
  const destroyConnection = (connection: VoiceConnectionLike): void => {
    const player = players.get(connection);
    player?.halt();
    deps.onPlaybackEnded?.(player !== undefined);
    if (connection.state.status !== "destroyed") {
      connection.destroy();
    }
  };

  // 外から destroyed にされた接続は、持っていないものとして扱う。
  // 通知の中から voice を呼ばれても同じ接続を拾い直さないよう、current を先に外す。
  const dropDestroyed = (): void => {
    if (current?.connection.state.status === "destroyed") {
      const { connection } = current;
      current = null;
      const player = players.get(connection);
      player?.halt();
      deps.onPlaybackEnded?.(player !== undefined);
    }
  };

  const join = async (userId: string): Promise<JoinResult> => {
    if (closing.signal.aborted) {
      return abandoned;
    }
    const channelId = deps.userChannel(userId);
    if (channelId === null) {
      return "not_in_voice";
    }
    dropDestroyed();
    if (current !== null) {
      if (current.connection.joinConfig.channelId === channelId) {
        return "joined";
      }
      const previous = current.connection;
      current = null;
      destroyConnection(previous);
    }
    let connection: VoiceConnectionLike;
    try {
      connection = deps.connect(channelId);
    } catch (error) {
      logger.error("VC への接続に失敗した。", {
        err: error,
        "todaimori.discord.channel.id": channelId,
      });
      return "failed";
    }
    // error は listener が無いと throw されてプロセスが落ちる。
    connection.on("error", (error) => {
      logger.error("VC の接続でエラーが起きた。", {
        err: error,
        "todaimori.discord.channel.id": channelId,
      });
    });
    // DAVE の鍵交換は Ready になる前に進むので、waitReady の前に付ける。
    // 接続の debug イベントには "[NW] [DAVE] ..." の形で届く。
    connection.on("debug", (message) => {
      if (message.startsWith("[NW] [DAVE] ")) {
        logger.debug("DAVE の debug 行を受けた。", {
          "todaimori.voice.dave_message": message,
        });
      }
    });
    // Disconnected は 4014 のほか、bot の移動や voice server の入れ替えでも起きる。
    // 移動と入れ替えは待てば再接続へ遷移するので、遷移しなかったときだけ閉じる。
    connection.on("disconnected", () => {
      deps.waitReconnect(connection, closing.signal).catch(() => {
        // 待つ間に leave や join で destroy されていれば、何もしない。
        if (connection.state.status === "destroyed") {
          return;
        }
        if (current?.connection === connection) {
          current = null;
        }
        destroyConnection(connection);
        logger.info("VC から切断された。", {
          "todaimori.discord.channel.id":
            connection.joinConfig.channelId ?? channelId,
        });
      });
    });
    current = { channelId, connection };
    try {
      await deps.waitReady(connection, closing.signal);
    } catch (error) {
      if (closing.signal.aborted) {
        return abandoned;
      }
      if (current?.connection === connection) {
        current = null;
      }
      destroyConnection(connection);
      logger.error("VC への接続に失敗した。", {
        err: error,
        "todaimori.discord.channel.id": channelId,
      });
      return "failed";
    }
    if (closing.signal.aborted) {
      return abandoned;
    }
    players.set(connection, deps.createPlayer(connection));
    receive(connection, channelId);
    logger.info("VC に入った。", { "todaimori.discord.channel.id": channelId });
    return "joined";
  };

  const leave = async (): Promise<LeaveResult> => {
    dropDestroyed();
    if (current === null) {
      return "not_joined";
    }
    const { connection } = current;
    // 動かされた後は、join の時点の ID と違う。null なら join の時点の ID を使う。
    const channelId = connection.joinConfig.channelId ?? current.channelId;
    current = null;
    destroyConnection(connection);
    logger.info("VC から出た。", { "todaimori.discord.channel.id": channelId });
    return "left";
  };

  // 直列の待ち行列に並ばない。並ぶと、join の Ready 待ち (最大 30 秒) が終わるまで終了できない。
  const destroy = async (): Promise<void> => {
    closing.abort();
    if (current === null) {
      return;
    }
    const { connection } = current;
    current = null;
    destroyConnection(connection);
  };

  const currentPlayer = (): VoicePlayerLike | undefined => {
    dropDestroyed();
    return current === null ? undefined : players.get(current.connection);
  };

  return {
    play: (pcm) => currentPlayer()?.play(pcm) ?? Promise.resolve(false),
    halt: () => currentPlayer()?.halt(),
    currentChannelId: () => {
      dropDestroyed();
      return current === null
        ? null
        : (current.connection.joinConfig.channelId ?? current.channelId);
    },
    join: (userId) => serial(() => join(userId)),
    leave: () => serial(leave),
    destroy,
  };
}
