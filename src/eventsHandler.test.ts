import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventsHandler } from "./eventsHandler.ts";
import type { EventsHandlerDeps } from "./eventsHandler.ts";
import type { ServerEvent } from "./server/events.ts";
import { loadSettings } from "./settings/load.ts";
import type { Settings } from "./settings/load.ts";
import { conversationId } from "./settings/resolve.ts";
import { recordingLogger } from "./testing/logger.ts";
import { createResponder } from "./voice/respond.ts";

let dir: string;
let settings: Settings;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "events-handler-"));
  await Bun.write(
    join(dir, "conversations", "general.md"),
    "---\nmodel: m\neffort: medium\n---\n",
  );
  await Bun.write(
    join(dir, "conversations", "vc.md"),
    "---\nchat:\n  response: false\n---\n",
  );
  settings = await loadSettings(dir, "p");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const running = {
  type: "conversation.running",
  conversation: { id: "c" },
} as unknown as ServerEvent;

type Failing = "apply" | "typing" | "currentChannelId";

function setup(
  options: {
    failing?: Failing;
    duplicate?: boolean;
    channelId?: string;
  } = {},
) {
  const calls: string[] = [];
  const duplicates: boolean[] = [];
  const logger = recordingLogger();
  const { linesOf } = logger;
  const call = (name: string, failing?: Failing) => {
    calls.push(name);
    if (failing !== undefined && failing === options.failing) {
      throw new Error("boom");
    }
  };
  const deps: EventsHandlerDeps = {
    logger,
    idPrefix: "p",
    store: { current: () => settings },
    state: {
      apply: () => {
        call("state.apply", "apply");
        return { duplicate: options.duplicate ?? false };
      },
      reset: () => call("state.reset"),
    },
    speakers: { onEvent: () => call("speakers") },
    bridges: {
      scheduler: { onEvent: () => call("scheduler") },
      task: { onEvent: () => call("task") },
    },
    voice: {
      voice: {
        currentChannelId: () => {
          call("voice.currentChannelId", "currentChannelId");
          return options.channelId ?? null;
        },
      },
      responder: createResponder(),
      speaker: {
        enqueue: async () => {
          call("speaker.enqueue");
          return "read";
        },
        stop: () => {},
      },
    },
    output: {
      typing: {
        onEvent: () => call("typing", "typing"),
        stopAll: () => call("typing.stopAll"),
      },
      poster: {
        onEvent: () => call("poster"),
        defer: () => {
          call("poster.defer");
          return () => call("post");
        },
      },
      approvals: {
        onEvent: (_event, state) => {
          call("approvals");
          duplicates.push(state.duplicate);
        },
      },
      questions: {
        onEvent: (_event, state) => {
          call("questions");
          duplicates.push(state.duplicate);
        },
      },
    },
    syncToServer: () => call("syncToServer"),
  };
  return {
    handler: createEventsHandler(deps),
    calls,
    duplicates,
    errors: () => linesOf("error").map((log) => log.msg),
  };
}

const order = [
  "state.apply",
  "typing",
  "scheduler",
  "task",
  "voice.currentChannelId",
  "poster",
  "speakers",
  "approvals",
  "questions",
];

test("イベントを決まった順に振り分ける", () => {
  const { handler, calls, duplicates } = setup();
  handler.onEvent(running);
  expect(calls).toStrictEqual(order);
  expect(duplicates).toStrictEqual([false, false]);
});

test("再現のイベントは、承認と質問に重複として渡す", () => {
  const { handler, duplicates } = setup({ duplicate: true });
  handler.onEvent(running);
  expect(duplicates).toStrictEqual([true, true]);
});

test.each([
  ["apply", "イベントを状態へ反映できなかった。"],
  ["typing", "イベントを入力中の表示へ反映できなかった。"],
  ["currentChannelId", "イベントを読み上げへ渡せなかった。"],
] as const)("%s が失敗しても後続へ渡す", (failing, message) => {
  const { handler, calls, errors } = setup({ failing });
  handler.onEvent(running);
  expect(calls).toStrictEqual(order);
  expect(errors()).toStrictEqual([message]);
});

test("bot のいる VC の応答は読み上げ、chat.response が false なら投稿を省く", () => {
  const { handler, calls } = setup({ channelId: "v1" });
  handler.onEvent({
    type: "message.created",
    conversation: {
      id: conversationId("p", {
        kind: "channel",
        channelId: "v1",
        voice: true,
      }),
    },
    message: { id: "m1", text: "はい。" },
  } as unknown as ServerEvent);
  expect(calls).toContain("speaker.enqueue");
  expect(calls).toContain("poster.defer");
  expect(calls).not.toContain("poster");
});

test("購読を開いたら、状態を捨ててから server と揃える", () => {
  const { handler, calls } = setup();
  handler.onOpen();
  expect(calls).toStrictEqual(["state.reset", "syncToServer"]);
});

test("接続が終わったら入力中の表示を止める", () => {
  const { handler, calls } = setup();
  handler.onClose();
  expect(calls).toStrictEqual(["typing.stopAll"]);
});
