import { expect, test } from "bun:test";
import { createPlayback } from "./playback.ts";

test("Playing に達してから Idle になった再生は true", async () => {
  const playback = createPlayback();
  const played = playback.begin();
  playback.playing();
  playback.idle();
  expect(await played).toBe(true);
});

test("Playing に達せずに Idle になった再生は false", async () => {
  const playback = createPlayback();
  const played = playback.begin();
  playback.idle();
  expect(await played).toBe(false);
});

test("error が出た再生は false。次の再生には持ち越さない", async () => {
  const playback = createPlayback();
  const first = playback.begin();
  playback.playing();
  playback.fail();
  playback.idle();
  expect(await first).toBe(false);

  const second = playback.begin();
  playback.playing();
  playback.idle();
  expect(await second).toBe(true);
});

test("次の再生を始めたら、前の分は解決する", async () => {
  const playback = createPlayback();
  const first = playback.begin();
  playback.playing();
  void playback.begin();
  expect(await first).toBe(true);
});
