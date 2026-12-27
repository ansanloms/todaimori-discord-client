import { expect, test } from "bun:test";
import { createSerial } from "./serial.ts";
import { flushMicrotasks as flush } from "./testing/flush.ts";

test("createSerial: task は渡した順に 1 件ずつ走り、結果を返す", async () => {
  const serial = createSerial();
  const events: string[] = [];
  const gate = Promise.withResolvers<void>();
  const first = serial(async () => {
    events.push("start1");
    await gate.promise;
    events.push("end1");
    return 1;
  });
  const second = serial(async () => {
    events.push("start2");
    return 2;
  });
  await flush();
  expect(events).toStrictEqual(["start1"]);

  gate.resolve();
  expect(await Promise.all([first, second])).toStrictEqual([1, 2]);
  expect(events).toStrictEqual(["start1", "end1", "start2"]);
});

test("createSerial: task の reject は呼び出し側に返り、後続の task は走る", async () => {
  const serial = createSerial();
  const failed = serial(async () => {
    throw new Error("boom");
  });
  const next = serial(async () => "next");
  await expect(failed).rejects.toThrow(/boom/);
  expect(await next).toBe("next");
});
