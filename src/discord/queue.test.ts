import { expect, jest, onTestFinished, test } from "bun:test";
import { createSerialQueue } from "./queue.ts";
import { flushMicrotasks as flush } from "../testing/flush.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("createSerialQueue: 同じ key の task は push した順に 1 件ずつ走る", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  const first = deferred();
  queue.push("a", async () => {
    events.push("start1");
    await first.promise;
    events.push("end1");
  });
  queue.push("a", async () => {
    events.push("start2");
  });
  await flush();
  expect(events).toStrictEqual(["start1"]);

  first.resolve();
  await queue.close(1000);
  expect(events).toStrictEqual(["start1", "end1", "start2"]);
});

test("createSerialQueue: 先の task が終わっても、後ろに積まれた task が残る間は順序を保つ", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  const gate = deferred();
  queue.push("a", async () => {
    events.push("A");
  });
  queue.push("a", async () => {
    events.push("B");
    await gate.promise;
  });
  await flush();
  queue.push("a", async () => {
    events.push("C");
  });
  await flush();
  expect(events).toStrictEqual(["A", "B"]);

  gate.resolve();
  await queue.close(1000);
  expect(events).toStrictEqual(["A", "B", "C"]);
});

test("createSerialQueue: 別の key の task は並行に走る", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  const gate = deferred();
  queue.push("a", async () => {
    events.push("a");
    await gate.promise;
  });
  queue.push("b", async () => {
    events.push("b");
  });
  await flush();
  expect(events).toStrictEqual(["a", "b"]);
  gate.resolve();
  await queue.close(1000);
});

test("createSerialQueue: task が reject しても、同じ key の次の task は走る", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  queue.push("a", async () => {
    throw new Error("boom");
  });
  queue.push("a", async () => {
    events.push("next");
  });
  const result = await queue.close(1000);
  expect(events).toStrictEqual(["next"]);
  expect(result).toStrictEqual({ timedOut: false, pending: 0 });
});

test("createSerialQueue: close の後の push は false を返し、走らない", async () => {
  const queue = createSerialQueue();
  await queue.close(1000);
  let ran = false;
  const accepted = queue.push("a", async () => {
    ran = true;
  });
  await flush();
  expect(accepted).toBe(false);
  expect(ran).toBe(false);
});

test("createSerialQueue: close は上限を過ぎたら timedOut と残りの件数を返す", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const queue = createSerialQueue();
  const gate = deferred();
  queue.push("a", () => gate.promise);
  queue.push("a", async () => {});
  const closing = queue.close(1000);
  await flush();
  jest.advanceTimersByTime(1000);
  expect(await closing).toStrictEqual({ timedOut: true, pending: 2 });
  gate.resolve();
});

test("createSerialQueue: 上限を過ぎた後、未開始の task は走らない", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const queue = createSerialQueue();
  const gate = deferred();
  let ran = false;
  queue.push("a", () => gate.promise);
  queue.push("a", async () => {
    ran = true;
  });
  const closing = queue.close(1000);
  await flush();
  jest.advanceTimersByTime(1000);
  await closing;
  gate.resolve();
  await flush();
  expect(ran).toBe(false);
});

test("createSerialQueue: 上限より先に流し切ったら timedOut にならず、タイマーも残らない", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const queue = createSerialQueue();
  const gate = deferred();
  queue.push("a", () => gate.promise);
  const closing = queue.close(1000);
  await flush();
  gate.resolve();
  expect(await closing).toStrictEqual({ timedOut: false, pending: 0 });
  // clearTimeout 済みなら、進めても何も起きない。
  jest.advanceTimersByTime(10_000);
});
