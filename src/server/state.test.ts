import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerEvent } from "@ansanloms/todaimori-server";
import { createEventState } from "./state.ts";

const config = {} as never;
const EXPIRES = "2026-01-01T00:10:00.000Z";
const EXPIRES_AT = Temporal.Instant.from(EXPIRES);

function running(id: string): ServerEvent {
  return {
    type: "conversation.running",
    conversation: { id, config },
  } as ServerEvent;
}

function idle(id: string): ServerEvent {
  return {
    type: "conversation.idle",
    conversation: { id, config },
  } as ServerEvent;
}

function approval(
  type: "requested" | "resolved" | "rejected",
  id: string,
  conversationId = "c1",
): ServerEvent {
  return {
    type: `approval.${type}`,
    approval: {
      id,
      conversation: { id: conversationId, config },
      expiresAt: EXPIRES,
    },
  } as unknown as ServerEvent;
}

function question(
  type: "requested" | "resolved" | "rejected",
  id: string,
  conversationId = "c1",
): ServerEvent {
  return {
    type: `question.${type}`,
    question: {
      id,
      conversation: { id: conversationId, config },
      expiresAt: EXPIRES,
    },
  } as unknown as ServerEvent;
}

test("running で busy になり、idle で戻る", () => {
  const state = createEventState();
  assert.equal(state.isBusy("c1"), false);
  state.apply(running("c1"));
  assert.equal(state.isBusy("c1"), true);
  assert.equal(state.isBusy("c2"), false);
  state.apply(idle("c1"));
  assert.equal(state.isBusy("c1"), false);
});

test("approval.requested で待ちに入り、running が無くても busy になる", () => {
  const state = createEventState();
  state.apply(approval("requested", "a1"));
  assert.equal(state.pendingApprovals().length, 1);
  assert.equal(state.isBusy("c1"), true);
});

test("approval.resolved と approval.rejected で待ちから消える", () => {
  for (const type of ["resolved", "rejected"] as const) {
    const state = createEventState();
    state.apply(approval("requested", "a1"));
    state.apply(approval(type, "a1"));
    assert.equal(state.pendingApprovals().length, 0);
    assert.equal(state.isBusy("c1"), false);
  }
});

test("question も承認と同じく待ちに入り、消える", () => {
  for (const type of ["resolved", "rejected"] as const) {
    const state = createEventState();
    state.apply(question("requested", "q1"));
    assert.equal(state.pendingQuestions().length, 1);
    assert.equal(state.isBusy("c1"), true);
    state.apply(question(type, "q1"));
    assert.equal(state.pendingQuestions().length, 0);
    assert.equal(state.isBusy("c1"), false);
  }
});

test("reset で running と待ちが空になる", () => {
  const state = createEventState();
  state.apply(running("c1"));
  state.apply(approval("requested", "a1", "c2"));
  state.apply(question("requested", "q1", "c3"));
  state.reset();
  assert.equal(state.isBusy("c1"), false);
  assert.equal(state.isBusy("c2"), false);
  assert.equal(state.isBusy("c3"), false);
  assert.deepEqual(state.pendingApprovals(), []);
  assert.deepEqual(state.pendingQuestions(), []);
});

test("初めての ID は duplicate: false", () => {
  const state = createEventState();
  assert.deepEqual(state.apply(approval("requested", "a1")), {
    duplicate: false,
  });
  assert.deepEqual(state.apply(question("requested", "q1")), {
    duplicate: false,
  });
});

test("requested 以外のイベントは duplicate: false を返す", () => {
  const state = createEventState();
  assert.deepEqual(state.apply(running("c1")), { duplicate: false });
  assert.deepEqual(state.apply(idle("c1")), { duplicate: false });
  for (const type of ["resolved", "rejected"] as const) {
    state.apply(approval("requested", "a1"));
    assert.deepEqual(state.apply(approval(type, "a1")), { duplicate: false });
    state.apply(question("requested", "q1"));
    assert.deepEqual(state.apply(question(type, "q1")), { duplicate: false });
  }
});

test("reset をまたいだ同じ ID の requested は duplicate: true で、待ちに復元される", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  state.apply(approval("requested", "a1"));
  state.apply(question("requested", "q1"));
  state.reset();
  assert.deepEqual(state.apply(approval("requested", "a1")), {
    duplicate: true,
  });
  assert.deepEqual(state.apply(question("requested", "q1")), {
    duplicate: true,
  });
  assert.equal(state.pendingApprovals().length, 1);
  assert.equal(state.pendingQuestions().length, 1);
  assert.equal(state.isBusy("c1"), true);
});

test("resolved と rejected の後の同じ ID の requested は duplicate: false", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  state.apply(approval("requested", "a1"));
  state.apply(approval("resolved", "a1"));
  assert.equal(state.apply(approval("requested", "a1")).duplicate, false);
  state.apply(approval("rejected", "a1"));
  assert.equal(state.apply(approval("requested", "a1")).duplicate, false);
  state.apply(question("requested", "q1"));
  state.apply(question("resolved", "q1"));
  assert.equal(state.apply(question("requested", "q1")).duplicate, false);
  state.apply(question("rejected", "q1"));
  assert.equal(state.apply(question("requested", "q1")).duplicate, false);
});

test("期限と余裕を過ぎた ID は reset で忘れ、余裕の内側では覚えている", () => {
  let current = EXPIRES_AT.subtract({ milliseconds: 1000 });
  const state = createEventState({ now: () => current });
  state.apply(approval("requested", "a1"));

  current = EXPIRES_AT.add({ milliseconds: 60_000 });
  state.reset();
  assert.equal(state.apply(approval("requested", "a1")).duplicate, true);

  current = EXPIRES_AT.add({ milliseconds: 60_001 });
  state.reset();
  assert.equal(state.apply(approval("requested", "a1")).duplicate, false);
});

test("Temporal の上限に近い期限でも、sweep は投げず ID を忘れない", () => {
  const limit = "+275760-09-13T00:00:00Z";
  const state = createEventState({ now: () => Temporal.Instant.from(limit) });
  const event = {
    type: "approval.requested",
    approval: {
      id: "a1",
      conversation: { id: "c1", config },
      expiresAt: limit,
    },
  } as unknown as ServerEvent;
  assert.doesNotThrow(() => state.apply(event));
  assert.doesNotThrow(() => state.reset());
  assert.equal(state.apply(event).duplicate, true);
});

test("承認と質問は同じ ID でも互いに重複としない", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  assert.equal(state.apply(approval("requested", "x")).duplicate, false);
  assert.equal(state.apply(question("requested", "x")).duplicate, false);
});

test("関係の無いイベントは状態を変えず duplicate: false", () => {
  const state = createEventState();
  const events = [
    { type: "conversation.updated", conversation: { id: "c1", config } },
    {
      type: "message.created",
      conversation: { id: "c1", config },
      message: { id: "m1", text: "hi" },
    },
    { type: "failure", conversation: { id: "c1", config } },
    { type: "scheduler.triggered" },
  ] as ServerEvent[];
  for (const event of events) {
    assert.deepEqual(state.apply(event), { duplicate: false });
  }
  assert.equal(state.isBusy("c1"), false);
  assert.deepEqual(state.pendingApprovals(), []);
  assert.deepEqual(state.pendingQuestions(), []);
});
