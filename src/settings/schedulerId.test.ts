import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSchedulerName,
  newRunId,
  parseSchedulerConversationId,
  RUN_ID_LENGTH,
  schedulerConversationId,
} from "./schedulerId.ts";

const RUN_ID = "123e4567-e89b-12d3-a456-426614174000";

test("newRunId は RUN_ID_LENGTH 文字で、実行ごとに異なる", () => {
  const a = newRunId();
  assert.equal(a.length, RUN_ID_LENGTH);
  assert.notEqual(a, newRunId());
});

test("組み立てた ID を分解すると runId と名前が戻る", () => {
  const id = schedulerConversationId("discord", RUN_ID, "daily");
  assert.equal(id, `discord:sched:${RUN_ID}:daily`);
  assert.deepEqual(parseSchedulerConversationId("discord", id), {
    runId: RUN_ID,
    name: "daily",
  });
});

test("名前が : を含んでも分解できる", () => {
  const id = schedulerConversationId("discord", RUN_ID, "a:b:c");
  assert.deepEqual(parseSchedulerConversationId("discord", id), {
    runId: RUN_ID,
    name: "a:b:c",
  });
});

test("newRunId で作った ID も分解できる", () => {
  const runId = newRunId();
  assert.deepEqual(
    parseSchedulerConversationId("d", schedulerConversationId("d", runId, "x")),
    { runId, name: "x" },
  );
});

test("旧 ID は undefined を返す", () => {
  assert.equal(
    parseSchedulerConversationId("discord", "discord:sched:daily"),
    undefined,
  );
  assert.equal(
    parseSchedulerConversationId("discord", "discord:sched:a:b"),
    undefined,
  );
});

test("ほかの接頭辞と sched でない ID は undefined を返す", () => {
  assert.equal(
    parseSchedulerConversationId("discord", `x:sched:${RUN_ID}:daily`),
    undefined,
  );
  assert.equal(
    parseSchedulerConversationId("discord", "discord:123456789012345678"),
    undefined,
  );
});

test("runId の形が不正なら undefined を返す", () => {
  const upper = RUN_ID.toUpperCase();
  assert.equal(
    parseSchedulerConversationId("discord", `discord:sched:${upper}:daily`),
    undefined,
  );
  assert.equal(
    parseSchedulerConversationId("discord", "discord:sched:abc:daily"),
    undefined,
  );
});

test("名前が不正なら undefined を返す", () => {
  assert.equal(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}:`),
    undefined,
  );
  assert.equal(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}:-a`),
    undefined,
  );
});

test("isSchedulerName は規則に合う名前だけを真にする", () => {
  assert.equal(isSchedulerName("morning"), true);
  assert.equal(isSchedulerName("a_b:c-1"), true);
  assert.equal(isSchedulerName("a/b"), false);
  assert.equal(isSchedulerName("-a"), false);
  assert.equal(isSchedulerName(" "), false);
  assert.equal(isSchedulerName(""), false);
});
