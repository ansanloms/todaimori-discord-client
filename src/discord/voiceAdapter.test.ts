import { EventEmitter } from "node:events";
import { expect, jest, onTestFinished, test } from "bun:test";
import { AudioPlayerStatus } from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { Client } from "discord.js";
import { recordingLogger } from "../testing/logger.ts";
import { createVoicePlayer, discordVoiceAdapter } from "./voiceAdapter.ts";

type Listener = (...args: unknown[]) => void;

function setup(options: { play?: () => void } = {}) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const listeners = new Map<string, Listener>();
  const stopped: unknown[] = [];
  const subscribed: unknown[] = [];
  const player = {
    on: (event: string, listener: Listener) => {
      listeners.set(event, listener);
    },
    play: options.play ?? (() => {}),
    stop: (force: boolean) => {
      stopped.push(force);
    },
  } as unknown as AudioPlayer;
  const voicePlayer = createVoicePlayer(
    {
      subscribe: (target: unknown) => {
        subscribed.push(target);
      },
    } as unknown as VoiceConnection,
    player,
    logger,
  );
  const change = (status: AudioPlayerStatus) =>
    listeners.get("stateChange")?.({}, { status });
  const fail = (error: Error) => listeners.get("error")?.(error);
  return {
    voicePlayer,
    player,
    change,
    fail,
    stopped,
    subscribed,
    errors: () => linesOf("error").map((log) => log.msg),
  };
}

const pcm = Buffer.alloc(3840);

test("player を接続に繋ぐ", () => {
  const { subscribed, player } = setup();
  expect(subscribed).toStrictEqual([player]);
});

test("Playing の後に Idle になった再生は true", async () => {
  const { voicePlayer, change } = setup();
  const played = voicePlayer.play(pcm);
  change(AudioPlayerStatus.Buffering);
  change(AudioPlayerStatus.Playing);
  change(AudioPlayerStatus.Idle);
  expect(await played).toBe(true);
});

test("Playing に達せずに Idle になった再生は false", async () => {
  const { voicePlayer, change } = setup();
  const played = voicePlayer.play(pcm);
  change(AudioPlayerStatus.Buffering);
  change(AudioPlayerStatus.Idle);
  expect(await played).toBe(false);
});

test("player の error が出た再生は false で、ログに出す", async () => {
  const { voicePlayer, change, fail, errors } = setup();
  const played = voicePlayer.play(pcm);
  change(AudioPlayerStatus.Playing);
  fail(new Error("boom"));
  change(AudioPlayerStatus.Idle);
  expect(await played).toBe(false);
  expect(errors()).toStrictEqual(["VC の再生でエラーが起きた。"]);
});

test("再生を始められなければ、すぐ false で解決してログに出す", async () => {
  const { voicePlayer, errors } = setup({
    play: () => {
      throw new Error("boom");
    },
  });
  expect(await voicePlayer.play(pcm)).toBe(false);
  expect(errors()).toStrictEqual(["VC の再生を始められなかった。"]);
});

test("halt は player を強制で止める", () => {
  const { voicePlayer, stopped } = setup();
  voicePlayer.halt();
  expect(stopped).toStrictEqual([true]);
});

// 遷移しない接続に対する待ち。timer は偽の時計に置く。
function waiting(name: "waitReady" | "waitReconnect") {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void jest.useRealTimers());
  const adapter = discordVoiceAdapter(
    {} as Client,
    "guild-1",
    recordingLogger(),
  );
  const connection = Object.assign(new EventEmitter(), {
    state: { status: "connecting-not-yet" },
    joinConfig: { channelId: null },
    receiver: { speaking: new EventEmitter() },
    destroy() {},
  });
  const closing = new AbortController();
  const result = adapter[name](connection, closing.signal).then(
    () => "resolved",
    () => "rejected",
  );
  return { connection, closing, result };
}

test("waitReconnect は片方の状態へ遷移したら、もう片方の待ちの listener を残さない", async () => {
  const { connection, result } = waiting("waitReconnect");
  connection.emit("signalling");
  expect(await result).toBe("resolved");
  expect(connection.listenerCount("connecting")).toBe(0);
});

test.each([
  { name: "waitReady", ms: 30_000 },
  { name: "waitReconnect", ms: 5_000 },
] as const)("$name は $ms ms で reject する", async ({ name, ms }) => {
  const { result } = waiting(name);
  let settled = false;
  void result.then(() => {
    settled = true;
  });
  jest.advanceTimersByTime(ms - 1);
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);

  jest.advanceTimersByTime(1);
  expect(await result).toBe("rejected");
});

test.each(["waitReady", "waitReconnect"] as const)(
  "%s は signal の abort で reject し、timer を残さない",
  async (name) => {
    const { closing, result } = waiting(name);
    expect(jest.getTimerCount()).toBe(1);

    closing.abort();
    expect(await result).toBe("rejected");
    expect(jest.getTimerCount()).toBe(0);
  },
);
