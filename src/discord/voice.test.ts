import { EventEmitter } from "node:events";
import { expect, test } from "bun:test";
import { createVoice } from "./voice.ts";
import type {
  Utterance,
  VoiceConnectionLike,
  VoicePlayerLike,
  VoiceStreamLike,
} from "./voice.ts";
import { recordingLogger } from "../testing/logger.ts";

class FakeStream extends EventEmitter {
  destroyed = false;
  destroy() {
    this.destroyed = true;
    this.emit("close");
  }
}

class FakeConnection extends EventEmitter {
  state = { status: "signalling" };
  destroyCount = 0;
  speaking = new EventEmitter();
  subscribed: FakeStream[] = [];
  receiver = { speaking: this.speaking };
  channelId: string;
  joinConfig: { channelId: string | null };
  constructor(channelId: string) {
    super();
    this.channelId = channelId;
    this.joinConfig = { channelId };
  }
  destroy() {
    // 実物と同じく、destroyed の接続の destroy() は throw する。
    if (this.state.status === "destroyed") {
      throw new Error("既に destroyed である。");
    }
    this.state.status = "destroyed";
    this.destroyCount += 1;
  }
}

function setup(options: {
  channels?: Record<string, string>;
  waitReady?: (
    connection: FakeConnection,
    signal: AbortSignal,
  ) => Promise<void>;
  waitReconnect?: (
    connection: FakeConnection,
    signal: AbortSignal,
  ) => Promise<void>;
  connect?: (channelId: string) => void;
  onEnded?: (ready: boolean) => void;
}) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const connections: FakeConnection[] = [];
  const utterances: Utterance[] = [];
  const played: Buffer[] = [];
  const halts: FakeConnection[] = [];
  let endedCount = 0;
  const voice = createVoice({
    logger,
    userIds: ["s1"],
    subscribe: (connection) => {
      const stream = new FakeStream();
      (connection as unknown as FakeConnection).subscribed.push(stream);
      return stream as unknown as VoiceStreamLike;
    },
    onUtterance: (utterance) => utterances.push(utterance),
    onPlaybackEnded: (ready) => {
      endedCount += 1;
      options.onEnded?.(ready);
    },
    createPlayer: (connection): VoicePlayerLike => ({
      play: async (pcm) => {
        played.push(pcm);
        return true;
      },
      halt: () => {
        halts.push(connection as unknown as FakeConnection);
      },
    }),
    userChannel: (userId) => options.channels?.[userId] ?? null,
    connect: (channelId) => {
      options.connect?.(channelId);
      const connection = new FakeConnection(channelId);
      connections.push(connection);
      return connection as VoiceConnectionLike;
    },
    waitReady: async (connection, signal) => {
      await (options.waitReady ?? (async () => {}))(
        connection as unknown as FakeConnection,
        signal,
      );
    },
    waitReconnect: async (connection, signal) => {
      await (options.waitReconnect ?? (async () => {}))(
        connection as unknown as FakeConnection,
        signal,
      );
    },
  });
  return {
    voice,
    connections,
    linesOf,
    utterances,
    played,
    halts,
    endedCount: () => endedCount,
  };
}

test("VC にいない実行者は not_in_voice で、接続しない", async () => {
  const { voice, connections } = setup({});
  expect(await voice.join("u1")).toBe("not_in_voice");
  expect(connections.length).toBe(0);
});

test("実行者の VC に接続して joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(1);
  expect(connections[0].channelId).toBe("vc-1");
});

test("同じ VC に入っていれば、接続を作り直さず joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(1);
  expect(connections[0].destroyCount).toBe(0);
});

test("別の VC に入っていれば、今の接続を destroy して入り直す", async () => {
  const channels: Record<string, string> = { u1: "vc-1" };
  const { voice, connections } = setup({ channels });
  await voice.join("u1");
  channels.u1 = "vc-2";
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(2);
  expect(connections[0].destroyCount).toBe(1);
  expect(connections[1].channelId).toBe("vc-2");
  expect(connections[1].destroyCount).toBe(0);
});

test("重なる join は直列に走り、接続が二重に残らない", async () => {
  const channels: Record<string, string> = { u1: "vc-1", u2: "vc-2" };
  const release: (() => void)[] = [];
  const { voice, connections } = setup({
    channels,
    waitReady: () => new Promise<void>((resolve) => release.push(resolve)),
  });
  const first = voice.join("u1");
  const second = voice.join("u2");
  await new Promise((resolve) => setImmediate(resolve));
  // 1 本目が済むまで、2 本目は接続を作らない。
  expect(connections.length).toBe(1);
  release[0]();
  expect(await first).toBe("joined");
  await new Promise((resolve) => setImmediate(resolve));
  expect(connections.length).toBe(2);
  expect(connections[0].destroyCount).toBe(1);
  release[1]();
  expect(await second).toBe("joined");
  expect(connections[1].destroyCount).toBe(0);
});

test("waitReady が失敗したら接続を destroy して failed を返す", async () => {
  const { voice, connections, linesOf } = setup({
    channels: { u1: "vc-1" },
    waitReady: async () => {
      throw new Error("timeout");
    },
  });
  expect(await voice.join("u1")).toBe("failed");
  expect(connections[0].destroyCount).toBe(1);
  expect(linesOf("error").length).toBe(1);
  // 失敗した接続は残らない。
  expect(await voice.leave()).toBe("not_joined");
});

test("leave は、接続が無ければ not_joined、あれば destroy して left を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  expect(await voice.leave()).toBe("not_joined");
  await voice.join("u1");
  expect(await voice.leave()).toBe("left");
  expect(connections[0].destroyCount).toBe(1);
  expect(await voice.leave()).toBe("not_joined");
});

test("disconnected から遷移が来なければ destroy し、info を出して、再接続しない", async () => {
  const { voice, connections, linesOf } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: async () => {
      throw new Error("timeout");
    },
  });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  await new Promise((resolve) => setImmediate(resolve));
  expect(connections[0].destroyCount).toBe(1);
  expect(connections.length).toBe(1);
  expect(
    linesOf("info").filter((log) => log.msg === "VC から切断された。").length,
  ).toBe(1);
  expect(await voice.leave()).toBe("not_joined");
});

test("動かされた後の切断のログには、今の VC の ID を出す", async () => {
  const { voice, connections, linesOf } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: async () => {
      throw new Error("timeout");
    },
  });
  await voice.join("u1");
  connections[0].joinConfig.channelId = "vc-2";
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  await new Promise((resolve) => setImmediate(resolve));
  const logs = linesOf("info").filter(
    (log) => log.msg === "VC から切断された。",
  );
  expect(logs.length).toBe(1);
  expect(logs[0].context["todaimori.discord.channel.id"]).toBe("vc-2");
});

test("disconnected から遷移が来たら、destroy せず接続を保つ", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  connections[0].state.status = "connecting";
  await new Promise((resolve) => setImmediate(resolve));
  expect(connections[0].destroyCount).toBe(0);
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(1);
});

test("待つ間に destroy された接続は、二重に destroy しない", async () => {
  const release: ((error: Error) => void)[] = [];
  const { voice, connections, linesOf } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: () => new Promise<void>((_, reject) => release.push(reject)),
  });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  expect(await voice.leave()).toBe("left");
  release[0](new Error("timeout"));
  await new Promise((resolve) => setImmediate(resolve));
  expect(connections[0].destroyCount).toBe(1);
  expect(
    linesOf("info").filter((log) => log.msg === "VC から切断された。").length,
  ).toBe(0);
});

test("外から destroyed にされた接続があれば、join は接続し直す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "destroyed";
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(2);
  expect(connections[0].destroyCount).toBe(0);
});

test("外から destroyed にされた接続に対して、leave は not_joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "destroyed";
  expect(await voice.leave()).toBe("not_joined");
});

test("bot が別の VC へ動かされた後、元の VC で join すると入り直す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].joinConfig.channelId = "vc-2";
  expect(await voice.join("u1")).toBe("joined");
  expect(connections.length).toBe(2);
  expect(connections[0].destroyCount).toBe(1);
  expect(connections[1].channelId).toBe("vc-1");
});

test("connect が throw したら、reject せず failed を返す", async () => {
  const { voice, linesOf } = setup({
    channels: { u1: "vc-1" },
    connect: () => {
      throw new Error("ギルドが cache に無い。");
    },
  });
  expect(await voice.join("u1")).toBe("failed");
  expect(linesOf("error").length).toBe(1);
  expect(await voice.leave()).toBe("not_joined");
});

test("error は listener が受け、error ログを出す", async () => {
  const { voice, connections, linesOf } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  expect(() => connections[0].emit("error", new Error("boom"))).not.toThrow();
  expect(linesOf("error").length).toBe(1);
});

test.each([
  {
    later: "解決",
    settle: (ready: PromiseWithResolvers<void>) => ready.resolve(),
  },
  {
    later: "失敗",
    settle: (ready: PromiseWithResolvers<void>) =>
      ready.reject(new Error("timeout")),
  },
])(
  "destroy は join の Ready 待ちを打ち切る。join は Ready 待ちが後で$laterしても解決せず、error ログを出さない",
  async ({ settle }) => {
    const ready = Promise.withResolvers<void>();
    const { voice, connections, linesOf } = setup({
      channels: { u1: "vc-1" },
      waitReady: () => ready.promise,
    });
    const results: unknown[] = [];
    void voice.join("u1").then((result) => results.push(result));
    // join の後ろに並んだ join も解決しない。
    void voice.join("u1").then((result) => results.push(result));
    await new Promise((resolve) => setImmediate(resolve));

    await voice.destroy();
    expect(connections[0].destroyCount).toBe(1);

    settle(ready);
    await new Promise((resolve) => setImmediate(resolve));
    expect(results).toStrictEqual([]);
    expect(connections.length).toBe(1);
    expect(linesOf("error")).toStrictEqual([]);
    expect(voice.currentChannelId()).toBe(null);
  },
);

test("destroy の後の join は接続せず、解決しない", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.destroy();
  const results: unknown[] = [];
  void voice.join("u1").then((result) => results.push(result));
  await new Promise((resolve) => setImmediate(resolve));
  expect(connections.length).toBe(0);
  expect(results).toStrictEqual([]);
});

test("打ち切った join の後ろに並んだ leave は解決しない", async () => {
  const { voice } = setup({
    channels: { u1: "vc-1" },
    waitReady: (_connection, signal) =>
      new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  const results: unknown[] = [];
  void voice.join("u1").then((result) => results.push(result));
  void voice.leave().then((result) => results.push(result));
  await new Promise((resolve) => setImmediate(resolve));

  await voice.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  expect(results).toStrictEqual([]);
});

test("destroy は waitReady と waitReconnect に渡した signal を abort する", async () => {
  const signals: AbortSignal[] = [];
  const keep = async (_connection: unknown, signal: AbortSignal) => {
    signals.push(signal);
  };
  const { voice, connections } = setup({
    channels: { u1: "vc-1" },
    waitReady: keep,
    waitReconnect: keep,
  });
  await voice.join("u1");
  connections[0].emit("disconnected");
  expect(signals.map((signal) => signal.aborted)).toStrictEqual([false, false]);

  await voice.destroy();
  expect(signals.map((signal) => signal.aborted)).toStrictEqual([true, true]);
});

test("destroy は接続を閉じる。接続が無ければ何もしない", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  await voice.destroy();
  await voice.destroy();
  expect(connections[0].destroyCount).toBe(1);
});

async function joined() {
  const { voice, connections, linesOf, utterances } = setup({
    channels: { u1: "c1" },
  });
  await voice.join("u1");
  return { voice, connection: connections[0], linesOf, utterances };
}

function emitPackets(stream: FakeStream, count: number) {
  for (let i = 0; i < count; i += 1) {
    stream.emit("data", Buffer.from([i % 256]));
  }
}

test("許可ユーザの発話は、stream が終わったら onUtterance に渡る", async () => {
  const { connection, linesOf, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  const stream = connection.subscribed[0];
  emitPackets(stream, 30);
  expect(utterances.length).toBe(0);
  stream.emit("end");
  stream.emit("close");

  expect(utterances.length).toBe(1);
  expect(utterances[0].userId).toBe("s1");
  expect(utterances[0].channelId).toBe("c1");
  expect(utterances[0].packets.length).toBe(30);
  expect(typeof utterances[0].durationMs).toBe("number");
  const line = linesOf("info").find(
    (log) => log.msg === "VC の発話を受信した。",
  );
  expect(line?.context["todaimori.voice.packet_count"]).toBe(30);
  expect(line?.context["todaimori.voice.error_count"]).toBe(0);
  expect(line?.context["todaimori.discord.user.id"]).toBe("s1");
  expect(line?.context["todaimori.discord.channel.id"]).toBe("c1");
  expect(typeof line?.context["todaimori.voice.speaking_ms"]).toBe("number");
});

test("25 パケット未満の発話は、行は出すが onUtterance に渡さない", async () => {
  const { connection, linesOf, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 24);
  connection.subscribed[0].emit("end");

  expect(utterances.length).toBe(0);
  const line = linesOf("info").find(
    (log) => log.msg === "VC の発話を受信した。",
  );
  expect(line?.context["todaimori.voice.packet_count"]).toBe(24);
});

test("25 パケットちょうどの発話は渡す", async () => {
  const { connection, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 25);
  connection.subscribed[0].emit("end");

  expect(utterances.length).toBe(1);
});

test("1500 パケットに達したら stream を閉じ、そこまでを 1 発話として渡す", async () => {
  const { connection, utterances, linesOf } = await joined();
  connection.speaking.emit("start", "s1");
  const stream = connection.subscribed[0];
  emitPackets(stream, 1500);

  expect(stream.destroyed).toBe(true);
  expect(utterances.length).toBe(1);
  expect(utterances[0].packets.length).toBe(1500);
  expect(
    linesOf("info").filter((log) => log.msg === "VC の発話を受信した。").length,
  ).toBe(1);
});

test("発話の途中で destroy したら、onUtterance に渡さない", async () => {
  const { voice, connection, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 25);
  await voice.destroy();
  connection.subscribed[0].emit("close");

  expect(utterances.length).toBe(0);
});

test("発話の途中で leave したら、そこまでを onUtterance に渡す", async () => {
  const { voice, connection, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 25);
  await voice.leave();
  connection.subscribed[0].emit("close");

  expect(utterances.length).toBe(1);
});

test("許可ユーザ以外の発話は購読もしない", async () => {
  const { connection, utterances } = await joined();
  connection.speaking.emit("start", "other");

  expect(connection.subscribed.length).toBe(0);
  expect(utterances.length).toBe(0);
});

test("購読中の start では張り直さず、終わった後の start で張り直す", async () => {
  const { connection } = await joined();
  connection.speaking.emit("start", "s1");
  connection.speaking.emit("start", "s1");
  expect(connection.subscribed.length).toBe(1);
  connection.subscribed[0].emit("close");
  connection.speaking.emit("start", "s1");
  expect(connection.subscribed.length).toBe(2);
});

test("data が無いまま speaking が end になったら、stream を閉じてパケット数 0 の行を出す", async () => {
  const { connection, linesOf, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  connection.speaking.emit("end", "s1");

  expect(connection.subscribed[0].destroyed).toBe(true);
  expect(utterances.length).toBe(0);
  const line = linesOf("info").find(
    (log) => log.msg === "VC の発話を受信した。",
  );
  expect(line?.context["todaimori.voice.packet_count"]).toBe(0);
});

test("stream の error を数えて error ログを出す", async () => {
  const { connection, linesOf } = await joined();
  connection.speaking.emit("start", "s1");
  connection.subscribed[0].emit("error", new Error("復号に失敗した。"));
  expect(linesOf("error").length).toBe(1);
  connection.subscribed[0].emit("close");
  const line = linesOf("info").find(
    (log) => log.msg === "VC の発話を受信した。",
  );
  expect(line?.context["todaimori.voice.error_count"]).toBe(1);
});

test("[NW] [DAVE] で始まる debug 行だけを debug ログに出す", async () => {
  const { connection, linesOf } = await joined();
  connection.emit("debug", "[NW] [DAVE] 復号に失敗した");
  connection.emit("debug", "[WS] ping");
  const lines = linesOf("debug").filter(
    (log) => "todaimori.voice.dave_message" in log.context,
  );
  expect(lines.length).toBe(1);
  expect(lines[0].context["todaimori.voice.dave_message"]).toBe(
    "[NW] [DAVE] 復号に失敗した",
  );
});

test("waitReady が解決する前の [NW] [DAVE] の debug 行も、debug ログに出す", async () => {
  const release: (() => void)[] = [];
  const { voice, connections, linesOf } = setup({
    channels: { u1: "c1" },
    waitReady: () => new Promise<void>((resolve) => release.push(resolve)),
  });
  const joining = voice.join("u1");
  await new Promise((resolve) => setImmediate(resolve));
  connections[0].emit("debug", "[NW] [DAVE] 鍵交換");
  release[0]();
  await joining;
  const lines = linesOf("debug").filter(
    (log) => "todaimori.voice.dave_message" in log.context,
  );
  expect(lines.length).toBe(1);
  expect(lines[0].context["todaimori.voice.dave_message"]).toBe(
    "[NW] [DAVE] 鍵交換",
  );
});

test("接続している間は play が PCM を再生の口へ渡し、halt が止める", async () => {
  const { voice, connections, played, halts } = setup({
    channels: { u1: "vc-1" },
  });
  await voice.join("u1");

  await voice.play(Buffer.from([1, 2]));
  voice.halt();

  expect(played).toStrictEqual([Buffer.from([1, 2])]);
  expect(halts).toStrictEqual([connections[0]]);
});

test("VC にいなければ play はすぐ解決し、halt は何もしない", async () => {
  const { voice, played, halts } = setup({});

  expect(await voice.play(Buffer.from([1]))).toBe(false);
  voice.halt();

  expect(played.length).toBe(0);
  expect(halts.length).toBe(0);
});

test("currentChannelId は今いる VC の ID を返し、出たら null を返す", async () => {
  const { voice } = setup({ channels: { u1: "vc-1" } });
  expect(voice.currentChannelId()).toBe(null);

  await voice.join("u1");
  expect(voice.currentChannelId()).toBe("vc-1");

  await voice.leave();
  expect(voice.currentChannelId()).toBe(null);
});

test("leave と destroy は再生を止める", async () => {
  const { voice, connections, halts } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  await voice.leave();
  expect(halts).toStrictEqual([connections[0]]);

  await voice.join("u1");
  await voice.destroy();
  expect(halts).toStrictEqual([connections[0], connections[1]]);
});

test("切断から戻らなければ再生を止める", async () => {
  const { voice, connections, halts } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: async () => {
      throw new Error("戻らない");
    },
  });
  await voice.join("u1");

  connections[0].emit("disconnected");
  await new Promise((resolve) => setImmediate(resolve));

  expect(halts).toStrictEqual([connections[0]]);
  expect(voice.currentChannelId()).toBe(null);
});

test("leave は接続を壊すとき onPlaybackEnded を呼ぶ", async () => {
  const { voice, endedCount } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  expect(endedCount()).toBe(0);
  await voice.leave();
  expect(endedCount()).toBe(1);
});

test("通知の中から halt を呼ばれても、壊れた接続を拾い直さず、通知は 1 回だけ呼ぶ", async () => {
  const hook: { run?: () => void } = {};
  const { voice, connections, endedCount } = setup({
    channels: { u1: "vc-1" },
    onEnded: () => hook.run?.(),
  });
  hook.run = () => voice.halt();
  await voice.join("u1");
  connections[0].state.status = "destroyed";
  expect(voice.currentChannelId()).toBe(null);
  expect(endedCount()).toBe(1);
  voice.halt();
  expect(endedCount()).toBe(1);
});

test("Ready になる前に接続が失敗したら、onPlaybackEnded に ready = false を渡す", async () => {
  const ended: boolean[] = [];
  const { voice } = setup({
    channels: { u1: "vc-1" },
    onEnded: (ready) => ended.push(ready),
    waitReady: async () => {
      throw new Error("timeout");
    },
  });

  expect(await voice.join("u1")).toBe("failed");
  expect(ended).toStrictEqual([false]);
});
