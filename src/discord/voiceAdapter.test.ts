import { expect, test } from "bun:test";
import { AudioPlayerStatus } from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import { recordingLogger } from "../testing/logger.ts";
import { createVoicePlayer } from "./voiceAdapter.ts";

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
