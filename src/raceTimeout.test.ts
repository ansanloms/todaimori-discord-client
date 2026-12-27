import { expect, jest, onTestFinished, test } from "bun:test";
import { raceTimeout } from "./raceTimeout.ts";
import { flushMicrotasks as flush } from "./testing/flush.ts";

function useFakeTimers() {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
}

test("raceTimeout: 上限より先に決着したら結果を返し、タイマーを残さない", async () => {
  useFakeTimers();
  expect(await raceTimeout(1000, async () => "done")).toBe("done");
  expect(jest.getTimerCount()).toBe(0);
});

test("raceTimeout: 上限に達したら timeout を返す", async () => {
  useFakeTimers();
  let result: unknown;
  void raceTimeout(1000, () => new Promise<void>(() => {})).then((value) => {
    result = value;
  });
  jest.advanceTimersByTime(999);
  await flush();
  expect(result).toBeUndefined();

  jest.advanceTimersByTime(1);
  await flush();
  expect(result).toBe("timeout");
});

test("raceTimeout: 上限より先の reject はそのまま投げ、タイマーを残さない", async () => {
  useFakeTimers();
  await expect(
    raceTimeout(1000, () => Promise.reject(new Error("boom"))),
  ).rejects.toThrow(/boom/);
  expect(jest.getTimerCount()).toBe(0);
});
