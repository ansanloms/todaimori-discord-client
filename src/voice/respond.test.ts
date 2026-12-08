import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { conversationId } from "../settings/resolve.ts";
import { decideSpoken } from "./respond.ts";

const idPrefix = "p";
const channelId = "123";
const vcId = conversationId(idPrefix, {
  kind: "channel",
  channelId,
  voice: true,
});

function created(id: string, text: string): ServerEvent {
  return {
    type: "message.created",
    conversation: { id, config: {} },
    message: { id: "m1", text },
  } as unknown as ServerEvent;
}

function decide(
  event: ServerEvent,
  overrides: Partial<Parameters<typeof decideSpoken>[0]> = {},
) {
  return decideSpoken({
    event,
    ttsEnabled: true,
    channelId,
    idPrefix,
    response: true,
    ...overrides,
  });
}

test("読み上げる応答で response が true なら、投稿して読み上げる", () => {
  assert.deepEqual(decide(created(vcId, "おはよう。")), {
    spoken: "おはよう。",
    skipPost: false,
    conversationId: vcId,
  });
});

test("読み上げる応答で response が false なら、投稿を省いて読み上げる", () => {
  assert.deepEqual(decide(created(vcId, "おはよう。"), { response: false }), {
    spoken: "おはよう。",
    skipPost: true,
    conversationId: vcId,
  });
});

test("response が false でも、読み上げる文が 0 件なら投稿する", () => {
  const result = decide(created(vcId, "```\ncode\n```"), { response: false });
  assert.equal(result.spoken, null);
  assert.equal(result.skipPost, false);
});

test("別の会話・VC にいない・TTS 無効なら、投稿して読み上げない", () => {
  const cases = [
    decide(created("other", "おはよう。"), { response: false }),
    decide(created(vcId, "おはよう。"), { channelId: null, response: false }),
    decide(created(vcId, "おはよう。"), { ttsEnabled: false, response: false }),
  ];
  for (const result of cases) {
    assert.equal(result.spoken, null);
    assert.equal(result.skipPost, false);
  }
});

test("message.created 以外は投稿して読み上げない", () => {
  const event = {
    type: "failure",
    conversation: { id: vcId, config: {} },
  } as unknown as ServerEvent;
  const result = decide(event, { response: false });
  assert.equal(result.spoken, null);
  assert.equal(result.skipPost, false);
});
