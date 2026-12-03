import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "../server/events.ts";
import { createSpeakers } from "./speakers.ts";

const event = (type: string, id: string) =>
  ({
    type,
    conversation: { id, config: { model: "m", effort: "e" } },
  }) as unknown as ServerEvent;

test("createSpeakers: 積んだ順に先頭の宛先を引く", () => {
  const speakers = createSpeakers();
  assert.equal(speakers.get("d:1"), undefined);

  speakers.enqueue("d:1", "u1");
  speakers.enqueue("d:1", "u2");

  assert.equal(speakers.get("d:1"), "u1");
});

test("createSpeakers: 先頭が宛先なしなら undefined を返す", () => {
  const speakers = createSpeakers();
  speakers.enqueue("d:1", undefined);
  speakers.enqueue("d:1", "u2");

  assert.equal(speakers.get("d:1"), undefined);
});

test("createSpeakers: conversation.idle で先頭を外し、次の宛先に進む", () => {
  const speakers = createSpeakers();
  speakers.enqueue("d:1", "u1");
  speakers.enqueue("d:1", "u2");
  speakers.enqueue("d:2", "u3");

  speakers.onEvent(event("conversation.running", "d:1"));
  assert.equal(speakers.get("d:1"), "u1");

  speakers.onEvent(event("conversation.idle", "d:1"));
  assert.equal(speakers.get("d:1"), "u2");
  assert.equal(speakers.get("d:2"), "u3");

  speakers.onEvent(event("conversation.idle", "d:1"));
  assert.equal(speakers.get("d:1"), undefined);
});

test("createSpeakers: 積んでいない会話の idle は何もしない", () => {
  const speakers = createSpeakers();
  speakers.onEvent(event("conversation.idle", "d:1"));
  speakers.enqueue("d:1", "u1");
  assert.equal(speakers.get("d:1"), "u1");
});

test("createSpeakers: cancel は印の入力だけを、位置によらず取り除く", () => {
  const speakers = createSpeakers();
  speakers.enqueue("d:1", "u1");
  const middle = speakers.enqueue("d:1", "u2");
  speakers.enqueue("d:1", "u3");

  speakers.cancel("d:1", middle);
  speakers.onEvent(event("conversation.idle", "d:1"));

  assert.equal(speakers.get("d:1"), "u3");
});

test("createSpeakers: cancel は先頭も取り除け、取り除いた後の再実行と未知の印は何もしない", () => {
  const speakers = createSpeakers();
  const head = speakers.enqueue("d:1", "u1");
  speakers.enqueue("d:1", "u2");

  speakers.cancel("d:1", head);
  assert.equal(speakers.get("d:1"), "u2");

  speakers.cancel("d:1", head);
  speakers.cancel("d:9", head);
  assert.equal(speakers.get("d:1"), "u2");
});

test("createSpeakers: clear はその会話だけを空にする", () => {
  const speakers = createSpeakers();
  const old = speakers.enqueue("d:1", "u1");
  speakers.enqueue("d:2", "u2");

  speakers.clear("d:1");
  assert.equal(speakers.get("d:1"), undefined);
  assert.equal(speakers.get("d:2"), "u2");

  // 捨てた分の印で cancel しても、後から積んだ分は巻き込まない。
  speakers.enqueue("d:1", "u3");
  speakers.cancel("d:1", old);
  assert.equal(speakers.get("d:1"), "u3");
});

test("createSpeakers: reset は全件捨てる", () => {
  const speakers = createSpeakers();
  speakers.enqueue("d:1", "u1");
  speakers.enqueue("d:2", "u2");

  speakers.reset();

  assert.equal(speakers.get("d:1"), undefined);
  assert.equal(speakers.get("d:2"), undefined);
});
