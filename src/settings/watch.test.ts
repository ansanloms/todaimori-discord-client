import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, jest, onTestFinished, test } from "bun:test";
import type { Logger } from "../logging/logging.ts";
import { watchConfig } from "./watch.ts";

const logger: Logger = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
};

type Ev = { eventType: string; filename: string | null };

// push したイベントを流す偽の watch。end() で正常終了、fail() で例外、signal で終了する。
function fakeWatch() {
  const queue: Ev[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let failure: unknown;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  return {
    push(filename: string | null) {
      queue.push({ eventType: "change", filename });
      notify();
    },
    end() {
      ended = true;
      notify();
    },
    fail(error: unknown) {
      failure = error;
      notify();
    },
    watch(_dir: string, options: { signal: AbortSignal }) {
      options.signal.addEventListener("abort", notify);
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            if (options.signal.aborted) {
              throw Object.assign(new Error("aborted"), { name: "AbortError" });
            }
            if (failure !== undefined) {
              throw failure;
            }
            const next = queue.shift();
            if (next !== undefined) {
              yield next;
              continue;
            }
            if (ended) {
              return;
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        },
      };
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("連続したイベントは debounce で 1 回の onChange にまとまる", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const fake = fakeWatch();
  const controller = new AbortController();
  let calls = 0;
  const done = watchConfig({
    dir: "/x",
    signal: controller.signal,
    debounceMs: 500,
    onChange: () => {
      calls++;
    },
    logger,
    watch: fake.watch,
  });

  fake.push("a.md");
  await tick();
  jest.advanceTimersByTime(300);
  fake.push("b.md");
  await tick();
  jest.advanceTimersByTime(300);
  expect(calls).toBe(0);
  jest.advanceTimersByTime(200);
  await tick();
  expect(calls).toBe(1);

  controller.abort();
  expect(await done).toBe(undefined);
});

test("dotfile のイベントは無視し、filename が null なら呼ぶ", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const fake = fakeWatch();
  const controller = new AbortController();
  let calls = 0;
  const done = watchConfig({
    dir: "/x",
    signal: controller.signal,
    debounceMs: 500,
    onChange: () => {
      calls++;
    },
    logger,
    watch: fake.watch,
  });

  fake.push(".reload-status.json");
  fake.push(".reload-status.json.tmp");
  fake.push("sub/.x.swp");
  fake.push(".git/index");
  fake.push(".git/objects/ab/cd");
  fake.push("conversations/.x.swp");
  await tick();
  jest.advanceTimersByTime(1000);
  await tick();
  expect(calls).toBe(0);

  fake.push("conversations/a.md");
  await tick();
  jest.advanceTimersByTime(500);
  await tick();
  expect(calls).toBe(1);

  fake.push(null);
  await tick();
  jest.advanceTimersByTime(500);
  await tick();
  expect(calls).toBe(2);

  controller.abort();
  await done;
});

test("abort で正常に解決し、debounce 中のタイマーも解除する", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const fake = fakeWatch();
  const controller = new AbortController();
  let calls = 0;
  const done = watchConfig({
    dir: "/x",
    signal: controller.signal,
    debounceMs: 500,
    onChange: () => {
      calls++;
    },
    logger,
    watch: fake.watch,
  });

  fake.push("a.md");
  await tick();
  controller.abort();
  expect(await done).toBe(undefined);
  jest.advanceTimersByTime(1000);
  await tick();
  expect(calls).toBe(0);
});

test("反復が正常に終わったら stopped を返す", async () => {
  const fake = fakeWatch();
  const done = watchConfig({
    dir: "/x",
    signal: new AbortController().signal,
    debounceMs: 10,
    onChange: () => {},
    logger,
    watch: fake.watch,
  });
  fake.end();
  expect(await done).toStrictEqual({ stopped: true });
});

test("反復が例外で終わったら stopped と err を返す", async () => {
  const fake = fakeWatch();
  const error = new Error("落ちた");
  const done = watchConfig({
    dir: "/x",
    signal: new AbortController().signal,
    debounceMs: 10,
    onChange: () => {},
    logger,
    watch: fake.watch,
  });
  fake.fail(error);
  expect(await done).toStrictEqual({ stopped: true, err: error });
});

test("onChange が例外を投げても、ログに出して監視を続ける", async () => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => jest.useRealTimers());
  const fake = fakeWatch();
  const controller = new AbortController();
  const logged: string[] = [];
  let calls = 0;
  const done = watchConfig({
    dir: "/x",
    signal: controller.signal,
    debounceMs: 100,
    onChange: async () => {
      calls++;
      throw new Error("失敗");
    },
    logger: { ...logger, error: (body) => logged.push(body) },
    watch: fake.watch,
  });

  fake.push("a.md");
  await tick();
  jest.advanceTimersByTime(100);
  await tick();
  fake.push("b.md");
  await tick();
  jest.advanceTimersByTime(100);
  await tick();

  expect(calls).toBe(2);
  expect(logged.length).toBe(2);
  controller.abort();
  expect(await done).toBe(undefined);
});

test("実ファイルでは、サブディレクトリへの書き込みで onChange が呼ばれる", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-"));
  const controller = new AbortController();
  try {
    await mkdir(join(dir, "sub"));
    const changed = Promise.withResolvers<void>();
    const done = watchConfig({
      dir,
      signal: controller.signal,
      debounceMs: 20,
      onChange: () => changed.resolve(),
      logger,
    });
    // watcher が張られるまで少し待ってから書く。
    await new Promise((resolve) => setTimeout(resolve, 100));
    await writeFile(join(dir, "sub", "a.md"), "x");
    await Promise.race([
      changed.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("onChange が呼ばれなかった")), 5000),
      ),
    ]);
    controller.abort();
    expect(await done).toBe(undefined);
  } finally {
    controller.abort();
    await rm(dir, { recursive: true, force: true });
  }
});
