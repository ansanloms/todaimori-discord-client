import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createVoice } from "./voice.ts";
import type { VoiceConnectionLike } from "./voice.ts";
import { collectingLogger } from "../testing/logs.ts";

class FakeConnection extends EventEmitter {
  state = { status: "signalling" };
  destroyCount = 0;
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
}) {
  const { logger, byLevel } = collectingLogger();
  const connections: FakeConnection[] = [];
  const voice = createVoice({
    logger,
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
  return { voice, connections, byLevel };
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
