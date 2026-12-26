import { expect, test } from "bun:test";
import {
  isTaskConversationId,
  parseTaskConversationId,
  taskConversationId,
} from "./taskId.ts";
import { schedulerConversationId } from "./schedulerId.ts";

const RUN_ID = "123e4567-e89b-12d3-a456-426614174000";

test("組み立てた ID を分解すると runId・channel・名前が戻る", () => {
  const id = taskConversationId("discord", RUN_ID, "555", "review");
  expect(id).toBe(`discord:task:${RUN_ID}:555:review`);
  expect(parseTaskConversationId("discord", id)).toStrictEqual({
    runId: RUN_ID,
    channel: "555",
    name: "review",
  });
});

test("名前が : を含んでも分解できる", () => {
  const id = taskConversationId("discord", RUN_ID, "555", "a:b:c");
  expect(parseTaskConversationId("discord", id)).toStrictEqual({
    runId: RUN_ID,
    channel: "555",
    name: "a:b:c",
  });
});

test("channel が空の task: の ID は分解できない", () => {
  expect(
    parseTaskConversationId("discord", `discord:task:${RUN_ID}::review`),
  ).toBe(undefined);
});

test("分解できない形は undefined を返す", () => {
  for (const id of [
    "discord:task:review",
    `discord:task:${RUN_ID}:review`,
    `discord:task:${RUN_ID}:abc:review`,
    `discord:task:not-a-run-id:555:review`,
    `discord:task:${RUN_ID}:555:-bad`,
    `other:task:${RUN_ID}:555:review`,
    `discord:555`,
  ]) {
    expect(parseTaskConversationId("discord", id), id).toBe(undefined);
    expect(isTaskConversationId("discord", id), id).toBe(false);
  }
});

test("sched: の ID は task の ID ではない", () => {
  const id = schedulerConversationId("discord", RUN_ID, "555", "review");
  expect(isTaskConversationId("discord", id)).toBe(false);
});

test("isTaskConversationId は task の ID を true にする", () => {
  expect(
    isTaskConversationId(
      "discord",
      taskConversationId("discord", RUN_ID, "555", "review"),
    ),
  ).toBe(true);
});
