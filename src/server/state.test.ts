import { expect, test } from "bun:test";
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
  expect(state.isBusy("c1")).toBe(false);
  state.apply(running("c1"));
  expect(state.isBusy("c1")).toBe(true);
  expect(state.isBusy("c2")).toBe(false);
  state.apply(idle("c1"));
  expect(state.isBusy("c1")).toBe(false);
});

test("approval.requested で待ちに入り、running が無くても busy になる", () => {
  const state = createEventState();
  state.apply(approval("requested", "a1"));
  expect(state.pendingApprovals().length).toBe(1);
  expect(state.isBusy("c1")).toBe(true);
});

test("approval.resolved と approval.rejected で待ちから消える", () => {
  for (const type of ["resolved", "rejected"] as const) {
    const state = createEventState();
    state.apply(approval("requested", "a1"));
    state.apply(approval(type, "a1"));
    expect(state.pendingApprovals().length).toBe(0);
    expect(state.isBusy("c1")).toBe(false);
  }
});

test("question も承認と同じく待ちに入り、消える", () => {
  for (const type of ["resolved", "rejected"] as const) {
    const state = createEventState();
    state.apply(question("requested", "q1"));
    expect(state.pendingQuestions().length).toBe(1);
    expect(state.isBusy("c1")).toBe(true);
    state.apply(question(type, "q1"));
    expect(state.pendingQuestions().length).toBe(0);
    expect(state.isBusy("c1")).toBe(false);
  }
});

test("reset で running と待ちが空になる", () => {
  const state = createEventState();
  state.apply(running("c1"));
  state.apply(approval("requested", "a1", "c2"));
  state.apply(question("requested", "q1", "c3"));
  state.reset();
  expect(state.isBusy("c1")).toBe(false);
  expect(state.isBusy("c2")).toBe(false);
  expect(state.isBusy("c3")).toBe(false);
  expect(state.pendingApprovals()).toStrictEqual([]);
  expect(state.pendingQuestions()).toStrictEqual([]);
});

test("初めての ID は duplicate: false", () => {
  const state = createEventState();
  expect(state.apply(approval("requested", "a1"))).toStrictEqual({
    duplicate: false,
  });
  expect(state.apply(question("requested", "q1"))).toStrictEqual({
    duplicate: false,
  });
});

test("requested 以外のイベントは duplicate: false を返す", () => {
  const state = createEventState();
  expect(state.apply(running("c1"))).toStrictEqual({ duplicate: false });
  expect(state.apply(idle("c1"))).toStrictEqual({ duplicate: false });
  for (const type of ["resolved", "rejected"] as const) {
    state.apply(approval("requested", "a1"));
    expect(state.apply(approval(type, "a1"))).toStrictEqual({
      duplicate: false,
    });
    state.apply(question("requested", "q1"));
    expect(state.apply(question(type, "q1"))).toStrictEqual({
      duplicate: false,
    });
  }
});

test("reset をまたいだ同じ ID の requested は duplicate: true で、待ちに復元される", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  state.apply(approval("requested", "a1"));
  state.apply(question("requested", "q1"));
  state.reset();
  expect(state.apply(approval("requested", "a1"))).toStrictEqual({
    duplicate: true,
  });
  expect(state.apply(question("requested", "q1"))).toStrictEqual({
    duplicate: true,
  });
  expect(state.pendingApprovals().length).toBe(1);
  expect(state.pendingQuestions().length).toBe(1);
  expect(state.isBusy("c1")).toBe(true);
});

test("resolved と rejected の後の同じ ID の requested は duplicate: false", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  state.apply(approval("requested", "a1"));
  state.apply(approval("resolved", "a1"));
  expect(state.apply(approval("requested", "a1")).duplicate).toBe(false);
  state.apply(approval("rejected", "a1"));
  expect(state.apply(approval("requested", "a1")).duplicate).toBe(false);
  state.apply(question("requested", "q1"));
  state.apply(question("resolved", "q1"));
  expect(state.apply(question("requested", "q1")).duplicate).toBe(false);
  state.apply(question("rejected", "q1"));
  expect(state.apply(question("requested", "q1")).duplicate).toBe(false);
});

test("期限と余裕を過ぎた ID は reset で忘れ、余裕の内側では覚えている", () => {
  let current = EXPIRES_AT.subtract({ milliseconds: 1000 });
  const state = createEventState({ now: () => current });
  state.apply(approval("requested", "a1"));

  current = EXPIRES_AT.add({ milliseconds: 60_000 });
  state.reset();
  expect(state.apply(approval("requested", "a1")).duplicate).toBe(true);

  current = EXPIRES_AT.add({ milliseconds: 60_001 });
  state.reset();
  expect(state.apply(approval("requested", "a1")).duplicate).toBe(false);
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
  expect(() => state.apply(event)).not.toThrow();
  expect(() => state.reset()).not.toThrow();
  expect(state.apply(event).duplicate).toBe(true);
});

test("承認と質問は同じ ID でも互いに重複としない", () => {
  const state = createEventState({
    now: () => EXPIRES_AT.subtract({ milliseconds: 1000 }),
  });
  expect(state.apply(approval("requested", "x")).duplicate).toBe(false);
  expect(state.apply(question("requested", "x")).duplicate).toBe(false);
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
    expect(state.apply(event)).toStrictEqual({ duplicate: false });
  }
  expect(state.isBusy("c1")).toBe(false);
  expect(state.pendingApprovals()).toStrictEqual([]);
  expect(state.pendingQuestions()).toStrictEqual([]);
});
