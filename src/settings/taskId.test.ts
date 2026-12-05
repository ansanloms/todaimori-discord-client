import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isTaskConversationId,
  parseTaskConversationId,
  taskConversationId,
} from "./taskId.ts";
import { schedulerConversationId } from "./schedulerId.ts";

const RUN_ID = "123e4567-e89b-12d3-a456-426614174000";

test("組み立てた ID を分解すると runId・channel・名前が戻る", () => {
  const id = taskConversationId("discord", RUN_ID, "555", "review");
  assert.equal(id, `discord:task:${RUN_ID}:555:review`);
  assert.deepEqual(parseTaskConversationId("discord", id), {
    runId: RUN_ID,
    channel: "555",
    name: "review",
  });
});

test("名前が : を含んでも分解できる", () => {
  const id = taskConversationId("discord", RUN_ID, "555", "a:b:c");
  assert.deepEqual(parseTaskConversationId("discord", id), {
    runId: RUN_ID,
    channel: "555",
    name: "a:b:c",
  });
});

test("channel が空の task: の ID は分解できない", () => {
  assert.equal(
    parseTaskConversationId("discord", `discord:task:${RUN_ID}::review`),
    undefined,
  );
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
    assert.equal(parseTaskConversationId("discord", id), undefined, id);
    assert.equal(isTaskConversationId("discord", id), false, id);
  }
});

test("sched: の ID は task の ID ではない", () => {
  const id = schedulerConversationId("discord", RUN_ID, "555", "review");
  assert.equal(isTaskConversationId("discord", id), false);
});

test("isTaskConversationId は task の ID を true にする", () => {
  assert.equal(
    isTaskConversationId(
      "discord",
      taskConversationId("discord", RUN_ID, "555", "review"),
    ),
    true,
  );
});
