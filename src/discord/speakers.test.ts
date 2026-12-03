import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { createSpeakers } from "./speakers.ts";

const event = (type: string, id: string, correlationId?: string) =>
  ({
    type,
    conversation: { id, config: { model: "m", effort: "e" } },
    ...(correlationId === undefined ? {} : { correlationId }),
  }) as unknown as ServerEvent;

test("createSpeakers: 登録した宛先を correlationId で引く", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  assert.notEqual(a, b);
  assert.equal(speakers.get(a), "u1");
  assert.equal(speakers.get(b), "u2");
});

test("createSpeakers: correlationId が無い・未登録なら undefined を返す", () => {
  const speakers = createSpeakers();
  speakers.register("d:1", "u1");

  assert.equal(speakers.get(undefined), undefined);
  assert.equal(speakers.get("unknown"), undefined);
});

test("createSpeakers: correlationId 付きの conversation.idle でその分だけ消える", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  speakers.onEvent(event("conversation.running", "d:1", a));
  assert.equal(speakers.get(a), "u1");

  speakers.onEvent(event("conversation.idle", "d:1", a));
  assert.equal(speakers.get(a), undefined);
  assert.equal(speakers.get(b), "u2");
});

test("createSpeakers: correlationId の無い idle は何も消さない", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");

  speakers.onEvent(event("conversation.idle", "d:1"));
  speakers.onEvent(event("conversation.idle", "d:1", "unknown"));

  assert.equal(speakers.get(a), "u1");
});

test("createSpeakers: cancel はその 1 件だけを取り除き、繰り返しても何もしない", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  speakers.cancel(a);
  speakers.cancel(a);
  speakers.cancel("unknown");

  assert.equal(speakers.get(a), undefined);
  assert.equal(speakers.get(b), "u2");
});

test("createSpeakers: take は最初の 1 回だけ宛先を返し、idle まで分は残る", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  assert.equal(speakers.take(a), "u1");
  assert.equal(speakers.take(a), undefined);
  assert.equal(speakers.take(undefined), undefined);
  assert.equal(speakers.take("unknown"), undefined);
  assert.equal(speakers.take(b), "u2");
  assert.equal(speakers.get(a), "u1");

  speakers.onEvent(event("conversation.idle", "d:1", a));
  assert.equal(speakers.get(a), undefined);
});
