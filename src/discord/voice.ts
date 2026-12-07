import type { Logger } from "../logger.ts";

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
    subscribe(userId: string): VoiceStreamLike;
  };
  destroy(): void;
};

export type VoiceStreamLike = {
  on(event: "data", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: () => void): unknown;
};

export type JoinResult = "joined" | "not_in_voice" | "failed";
export type LeaveResult = "left" | "not_joined";

export type VoiceDeps = {
  logger: Logger;
  // 実行者がいる VC の ID。いなければ null。
  userChannel: (userId: string) => string | null;
  connect: (channelId: string) => VoiceConnectionLike;
  // Ready になるまで待つ。ならなければ reject する。
  waitReady: (connection: VoiceConnectionLike) => Promise<void>;
  // Signalling か Connecting へ遷移するまで待つ。遷移しなければ reject する。
  waitReconnect: (connection: VoiceConnectionLike) => Promise<void>;
};

export type Voice = {
  join: (userId: string) => Promise<JoinResult>;
  leave: () => Promise<LeaveResult>;
  // 終了処理用。接続があれば閉じる。
  destroy: () => Promise<void>;
};

// 接続は 1 つだけ持つ。join と leave は待ち行列 1 本で直列にし、入っている最中の次の操作で接続が二重に残らないようにする。
export function createVoice(deps: VoiceDeps): Voice {
  const { logger } = deps;
  let current: { channelId: string; connection: VoiceConnectionLike } | null =
    null;
  let tail: Promise<unknown> = Promise.resolve();

  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };

  // 数が 0 の行は、届いたが復号できなかった発話を表す (DAVE の復号の失敗は stream に流れない)。
  const probeReceive = (
    connection: VoiceConnectionLike,
    channelId: string,
  ): void => {
    const streams = new Set<string>();
    const speakers = new Map<
      string,
      { packets: number; errors: number; startedAt: number }
    >();
    connection.receiver.speaking.on("start", (speakerId) => {
      const speaker = speakers.get(speakerId) ?? {
        packets: 0,
        errors: 0,
        startedAt: 0,
      };
      speaker.startedAt = Temporal.Now.instant().epochMilliseconds;
      speakers.set(speakerId, speaker);
      if (streams.has(speakerId)) {
        return;
      }
      streams.add(speakerId);
      const stream = connection.receiver.subscribe(speakerId);
      stream.on("data", () => {
        speaker.packets += 1;
      });
      stream.on("error", (error) => {
        speaker.errors += 1;
        logger.error("VC の受信でエラーが起きた。", {
          err: error,
          "todaimori.discord.user.id": speakerId,
          "todaimori.discord.channel.id": channelId,
        });
      });
      stream.on("close", () => {
        streams.delete(speakerId);
      });
    });
    connection.receiver.speaking.on("end", (speakerId) => {
      const speaker = speakers.get(speakerId);
      if (speaker === undefined) {
        return;
      }
      logger.info("VC の発話を受信した。", {
        "todaimori.discord.user.id": speakerId,
        "todaimori.discord.channel.id": channelId,
        "todaimori.voice.packet_count": speaker.packets,
        "todaimori.voice.error_count": speaker.errors,
        "todaimori.voice.speaking_ms":
          Temporal.Now.instant().epochMilliseconds - speaker.startedAt,
      });
      speaker.packets = 0;
      speaker.errors = 0;
    });
  };

  // destroyed の接続の destroy() は throw するので、状態を見てから呼ぶ。
  const destroyConnection = (connection: VoiceConnectionLike): void => {
    if (connection.state.status !== "destroyed") {
      connection.destroy();
    }
  };

  // 外から destroyed にされた接続は、持っていないものとして扱う。
  const dropDestroyed = (): void => {
    if (current?.connection.state.status === "destroyed") {
      current = null;
    }
  };

  const join = async (userId: string): Promise<JoinResult> => {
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
      deps.waitReconnect(connection).catch(() => {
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
      await deps.waitReady(connection);
    } catch (error) {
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
    probeReceive(connection, channelId);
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

  const destroy = async (): Promise<void> => {
    if (current === null) {
      return;
    }
    const { connection } = current;
    current = null;
    destroyConnection(connection);
  };

  return {
    join: (userId) => serial(() => join(userId)),
    leave: () => serial(leave),
    destroy: () => serial(destroy),
  };
}
