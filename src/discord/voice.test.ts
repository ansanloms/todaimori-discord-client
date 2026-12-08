import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createVoice } from "./voice.ts";
import type {
  Utterance,
  VoiceConnectionLike,
  VoicePlayerLike,
  VoiceStreamLike,
} from "./voice.ts";
import { collectingLogger } from "../testing/logs.ts";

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
  waitReady?: (connection: FakeConnection) => Promise<void>;
  waitReconnect?: (connection: FakeConnection) => Promise<void>;
  connect?: (channelId: string) => void;
  onEnded?: () => void;
}) {
  const { logger, byLevel } = collectingLogger();
  const connections: FakeConnection[] = [];
  const utterances: Utterance[] = [];
  const played: Buffer[] = [];
  const halts: FakeConnection[] = [];
  let speakingCount = 0;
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
    onUserSpeaking: () => {
      speakingCount += 1;
    },
    onPlaybackEnded: () => {
      endedCount += 1;
      options.onEnded?.();
    },
    createPlayer: (connection): VoicePlayerLike => ({
      play: async (pcm) => {
        played.push(pcm);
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
    waitReady: async (connection) => {
      await (options.waitReady ?? (async () => {}))(
        connection as unknown as FakeConnection,
      );
    },
    waitReconnect: async (connection) => {
      await (options.waitReconnect ?? (async () => {}))(
        connection as unknown as FakeConnection,
      );
    },
  });
  return {
    voice,
    connections,
    byLevel,
    utterances,
    played,
    halts,
    speakingCount: () => speakingCount,
    endedCount: () => endedCount,
  };
}

test("VC にいない実行者は not_in_voice で、接続しない", async () => {
  const { voice, connections } = setup({});
  assert.equal(await voice.join("u1"), "not_in_voice");
  assert.equal(connections.length, 0);
});

test("実行者の VC に接続して joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 1);
  assert.equal(connections[0].channelId, "vc-1");
});

test("同じ VC に入っていれば、接続を作り直さず joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 1);
  assert.equal(connections[0].destroyCount, 0);
});

test("別の VC に入っていれば、今の接続を destroy して入り直す", async () => {
  const channels: Record<string, string> = { u1: "vc-1" };
  const { voice, connections } = setup({ channels });
  await voice.join("u1");
  channels.u1 = "vc-2";
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 2);
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(connections[1].channelId, "vc-2");
  assert.equal(connections[1].destroyCount, 0);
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
  assert.equal(connections.length, 1);
  release[0]();
  assert.equal(await first, "joined");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connections.length, 2);
  assert.equal(connections[0].destroyCount, 1);
  release[1]();
  assert.equal(await second, "joined");
  assert.equal(connections[1].destroyCount, 0);
});

test("waitReady が失敗したら接続を destroy して failed を返す", async () => {
  const { voice, connections, byLevel } = setup({
    channels: { u1: "vc-1" },
    waitReady: async () => {
      throw new Error("timeout");
    },
  });
  assert.equal(await voice.join("u1"), "failed");
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(byLevel("ERROR").length, 1);
  // 失敗した接続は残らない。
  assert.equal(await voice.leave(), "not_joined");
});

test("leave は、接続が無ければ not_joined、あれば destroy して left を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  assert.equal(await voice.leave(), "not_joined");
  await voice.join("u1");
  assert.equal(await voice.leave(), "left");
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(await voice.leave(), "not_joined");
});

test("disconnected から遷移が来なければ destroy し、info を出して、再接続しない", async () => {
  const { voice, connections, byLevel } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: async () => {
      throw new Error("timeout");
    },
  });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(connections.length, 1);
  assert.equal(
    byLevel("INFO").filter((log) => log.body === "VC から切断された。").length,
    1,
  );
  assert.equal(await voice.leave(), "not_joined");
});

test("動かされた後の切断のログには、今の VC の ID を出す", async () => {
  const { voice, connections, byLevel } = setup({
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
  const logs = byLevel("INFO").filter(
    (log) => log.body === "VC から切断された。",
  );
  assert.equal(logs.length, 1);
  assert.equal(logs[0].attributes["todaimori.discord.channel.id"], "vc-2");
});

test("disconnected から遷移が来たら、destroy せず接続を保つ", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  connections[0].state.status = "connecting";
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connections[0].destroyCount, 0);
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 1);
});

test("待つ間に destroy された接続は、二重に destroy しない", async () => {
  const release: ((error: Error) => void)[] = [];
  const { voice, connections, byLevel } = setup({
    channels: { u1: "vc-1" },
    waitReconnect: () => new Promise<void>((_, reject) => release.push(reject)),
  });
  await voice.join("u1");
  connections[0].state.status = "disconnected";
  connections[0].emit("disconnected");
  assert.equal(await voice.leave(), "left");
  release[0](new Error("timeout"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(
    byLevel("INFO").filter((log) => log.body === "VC から切断された。").length,
    0,
  );
});

test("外から destroyed にされた接続があれば、join は接続し直す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "destroyed";
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 2);
  assert.equal(connections[0].destroyCount, 0);
});

test("外から destroyed にされた接続に対して、leave は not_joined を返す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].state.status = "destroyed";
  assert.equal(await voice.leave(), "not_joined");
});

test("bot が別の VC へ動かされた後、元の VC で join すると入り直す", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  connections[0].joinConfig.channelId = "vc-2";
  assert.equal(await voice.join("u1"), "joined");
  assert.equal(connections.length, 2);
  assert.equal(connections[0].destroyCount, 1);
  assert.equal(connections[1].channelId, "vc-1");
});

test("connect が throw したら、reject せず failed を返す", async () => {
  const { voice, byLevel } = setup({
    channels: { u1: "vc-1" },
    connect: () => {
      throw new Error("ギルドが cache に無い。");
    },
  });
  assert.equal(await voice.join("u1"), "failed");
  assert.equal(byLevel("ERROR").length, 1);
  assert.equal(await voice.leave(), "not_joined");
});

test("error は listener が受け、error ログを出す", async () => {
  const { voice, connections, byLevel } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  assert.doesNotThrow(() => connections[0].emit("error", new Error("boom")));
  assert.equal(byLevel("ERROR").length, 1);
});

test("destroy は接続を閉じる。接続が無ければ何もしない", async () => {
  const { voice, connections } = setup({ channels: { u1: "vc-1" } });
  await voice.destroy();
  await voice.join("u1");
  await voice.destroy();
  assert.equal(connections[0].destroyCount, 1);
});

async function joined() {
  const { voice, connections, byLevel, utterances } = setup({
    channels: { u1: "c1" },
  });
  await voice.join("u1");
  return { connection: connections[0], byLevel, utterances };
}

function emitPackets(stream: FakeStream, count: number) {
  for (let i = 0; i < count; i += 1) {
    stream.emit("data", Buffer.from([i % 256]));
  }
}

test("許可ユーザの発話は、stream が終わったら onUtterance に渡る", async () => {
  const { connection, byLevel, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  const stream = connection.subscribed[0];
  emitPackets(stream, 30);
  assert.equal(utterances.length, 0);
  stream.emit("end");
  stream.emit("close");

  assert.equal(utterances.length, 1);
  assert.equal(utterances[0].userId, "s1");
  assert.equal(utterances[0].channelId, "c1");
  assert.equal(utterances[0].packets.length, 30);
  assert.equal(typeof utterances[0].durationMs, "number");
  const line = byLevel("INFO").find(
    (log) => log.body === "VC の発話を受信した。",
  );
  assert.equal(line?.attributes["todaimori.voice.packet_count"], 30);
  assert.equal(line?.attributes["todaimori.voice.error_count"], 0);
  assert.equal(line?.attributes["todaimori.discord.user.id"], "s1");
  assert.equal(line?.attributes["todaimori.discord.channel.id"], "c1");
  assert.equal(
    typeof line?.attributes["todaimori.voice.speaking_ms"],
    "number",
  );
});

test("25 パケット未満の発話は、行は出すが onUtterance に渡さない", async () => {
  const { connection, byLevel, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 24);
  connection.subscribed[0].emit("end");

  assert.equal(utterances.length, 0);
  const line = byLevel("INFO").find(
    (log) => log.body === "VC の発話を受信した。",
  );
  assert.equal(line?.attributes["todaimori.voice.packet_count"], 24);
});

test("25 パケットちょうどの発話は渡す", async () => {
  const { connection, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  emitPackets(connection.subscribed[0], 25);
  connection.subscribed[0].emit("end");

  assert.equal(utterances.length, 1);
});

test("1500 パケットに達したら stream を閉じ、そこまでを 1 発話として渡す", async () => {
  const { connection, utterances, byLevel } = await joined();
  connection.speaking.emit("start", "s1");
  const stream = connection.subscribed[0];
  emitPackets(stream, 1500);

  assert.equal(stream.destroyed, true);
  assert.equal(utterances.length, 1);
  assert.equal(utterances[0].packets.length, 1500);
  assert.equal(
    byLevel("INFO").filter((log) => log.body === "VC の発話を受信した。")
      .length,
    1,
  );
});

test("許可ユーザ以外の発話は購読もしない", async () => {
  const { connection, utterances } = await joined();
  connection.speaking.emit("start", "other");

  assert.equal(connection.subscribed.length, 0);
  assert.equal(utterances.length, 0);
});

test("購読中の start では張り直さず、終わった後の start で張り直す", async () => {
  const { connection } = await joined();
  connection.speaking.emit("start", "s1");
  connection.speaking.emit("start", "s1");
  assert.equal(connection.subscribed.length, 1);
  connection.subscribed[0].emit("close");
  connection.speaking.emit("start", "s1");
  assert.equal(connection.subscribed.length, 2);
});

test("data が無いまま speaking が end になったら、stream を閉じてパケット数 0 の行を出す", async () => {
  const { connection, byLevel, utterances } = await joined();
  connection.speaking.emit("start", "s1");
  connection.speaking.emit("end", "s1");

  assert.equal(connection.subscribed[0].destroyed, true);
  assert.equal(utterances.length, 0);
  const line = byLevel("INFO").find(
    (log) => log.body === "VC の発話を受信した。",
  );
  assert.equal(line?.attributes["todaimori.voice.packet_count"], 0);
});

test("stream の error を数えて error ログを出す", async () => {
  const { connection, byLevel } = await joined();
  connection.speaking.emit("start", "s1");
  connection.subscribed[0].emit("error", new Error("復号に失敗した。"));
  assert.equal(byLevel("ERROR").length, 1);
  connection.subscribed[0].emit("close");
  const line = byLevel("INFO").find(
    (log) => log.body === "VC の発話を受信した。",
  );
  assert.equal(line?.attributes["todaimori.voice.error_count"], 1);
});

test("[NW] [DAVE] で始まる debug 行だけを debug ログに出す", async () => {
  const { connection, byLevel } = await joined();
  connection.emit("debug", "[NW] [DAVE] 復号に失敗した");
  connection.emit("debug", "[WS] ping");
  const lines = byLevel("DEBUG").filter(
    (log) => "todaimori.voice.dave_message" in log.attributes,
  );
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0].attributes["todaimori.voice.dave_message"],
    "[NW] [DAVE] 復号に失敗した",
  );
});

test("waitReady が解決する前の [NW] [DAVE] の debug 行も、debug ログに出す", async () => {
  const release: (() => void)[] = [];
  const { voice, connections, byLevel } = setup({
    channels: { u1: "c1" },
    waitReady: () => new Promise<void>((resolve) => release.push(resolve)),
  });
  const joining = voice.join("u1");
  await new Promise((resolve) => setImmediate(resolve));
  connections[0].emit("debug", "[NW] [DAVE] 鍵交換");
  release[0]();
  await joining;
  const lines = byLevel("DEBUG").filter(
    (log) => "todaimori.voice.dave_message" in log.attributes,
  );
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0].attributes["todaimori.voice.dave_message"],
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

  assert.deepEqual(played, [Buffer.from([1, 2])]);
  assert.deepEqual(halts, [connections[0]]);
});

test("VC にいなければ play はすぐ解決し、halt は何もしない", async () => {
  const { voice, played, halts } = setup({});

  await voice.play(Buffer.from([1]));
  voice.halt();

  assert.equal(played.length, 0);
  assert.equal(halts.length, 0);
});

test("currentChannelId は今いる VC の ID を返し、出たら null を返す", async () => {
  const { voice } = setup({ channels: { u1: "vc-1" } });
  assert.equal(voice.currentChannelId(), null);

  await voice.join("u1");
  assert.equal(voice.currentChannelId(), "vc-1");

  await voice.leave();
  assert.equal(voice.currentChannelId(), null);
});

test("leave と destroy は再生を止める", async () => {
  const { voice, connections, halts } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  await voice.leave();
  assert.deepEqual(halts, [connections[0]]);

  await voice.join("u1");
  await voice.destroy();
  assert.deepEqual(halts, [connections[0], connections[1]]);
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

  assert.deepEqual(halts, [connections[0]]);
  assert.equal(voice.currentChannelId(), null);
});

test("許可ユーザの発話が 25 パケットに達したら onUserSpeaking を 1 回呼び、許可しないユーザでは呼ばない", async () => {
  const { voice, connections, speakingCount } = setup({
    channels: { u1: "vc-1" },
  });
  await voice.join("u1");

  connections[0].speaking.emit("start", "other");
  assert.equal(connections[0].subscribed.length, 0);
  assert.equal(speakingCount(), 0);

  connections[0].speaking.emit("start", "s1");
  const stream = connections[0].subscribed[0];
  // 話し始めただけでは呼ばない。
  assert.equal(speakingCount(), 0);
  for (let i = 0; i < 24; i += 1) {
    stream.emit("data", Buffer.from([0]));
  }
  assert.equal(speakingCount(), 0);
  stream.emit("data", Buffer.from([0]));
  assert.equal(speakingCount(), 1);
  // 同じ発話では 1 回だけ。
  stream.emit("data", Buffer.from([0]));
  assert.equal(speakingCount(), 1);
});

test("leave は接続を壊すとき onPlaybackEnded を呼ぶ", async () => {
  const { voice, endedCount } = setup({ channels: { u1: "vc-1" } });
  await voice.join("u1");
  assert.equal(endedCount(), 0);
  await voice.leave();
  assert.equal(endedCount(), 1);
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
  assert.equal(voice.currentChannelId(), null);
  assert.equal(endedCount(), 1);
  voice.halt();
  assert.equal(endedCount(), 1);
});
