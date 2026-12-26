import { expect, test } from "bun:test";
import {
  isSchedulerConversationId,
  isSchedulerName,
  newRunId,
  parseSchedulerConversationId,
  RUN_ID_LENGTH,
  schedulerConversationId,
} from "./schedulerId.ts";

const RUN_ID = "123e4567-e89b-12d3-a456-426614174000";

test("newRunId は RUN_ID_LENGTH 文字で、実行ごとに異なる", () => {
  const a = newRunId();
  expect(a.length).toBe(RUN_ID_LENGTH);
  expect(a).not.toBe(newRunId());
});

test("channel なしで組み立てた ID を分解すると runId と名前が戻り、channel は undefined", () => {
  const id = schedulerConversationId("discord", RUN_ID, undefined, "daily");
  expect(id).toBe(`discord:sched:${RUN_ID}::daily`);
  expect(parseSchedulerConversationId("discord", id)).toStrictEqual({
    runId: RUN_ID,
    channel: undefined,
    name: "daily",
  });
});

test("channel ありで組み立てた ID を分解すると channel も戻る", () => {
  const id = schedulerConversationId("discord", RUN_ID, "555", "daily");
  expect(id).toBe(`discord:sched:${RUN_ID}:555:daily`);
  expect(parseSchedulerConversationId("discord", id)).toStrictEqual({
    runId: RUN_ID,
    channel: "555",
    name: "daily",
  });
});

test("名前が : を含んでも分解できる", () => {
  for (const channel of [undefined, "555"]) {
    const id = schedulerConversationId("discord", RUN_ID, channel, "a:b:c");
    expect(parseSchedulerConversationId("discord", id)).toStrictEqual({
      runId: RUN_ID,
      channel,
      name: "a:b:c",
    });
  }
});

test("newRunId で作った ID も分解できる", () => {
  const runId = newRunId();
  expect(
    parseSchedulerConversationId(
      "d",
      schedulerConversationId("d", runId, "7", "x"),
    ),
  ).toStrictEqual({ runId, channel: "7", name: "x" });
});

test("channel が数字だけでなければ undefined を返す", () => {
  expect(
    parseSchedulerConversationId(
      "discord",
      `discord:sched:${RUN_ID}:abc:daily`,
    ),
  ).toBe(undefined);
});

test("旧 ID は undefined を返す", () => {
  expect(parseSchedulerConversationId("discord", "discord:sched:daily")).toBe(
    undefined,
  );
  expect(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}:daily`),
  ).toBe(undefined);
  // 名前の先頭の区切りが数字だけだと channel と読まれる。これは許容している。
  expect(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}:1:a`),
  ).toStrictEqual({ runId: RUN_ID, channel: "1", name: "a" });
});

test("ほかの接頭辞と sched でない ID は undefined を返す", () => {
  expect(
    parseSchedulerConversationId("discord", `x:sched:${RUN_ID}::daily`),
  ).toBe(undefined);
  expect(
    parseSchedulerConversationId("discord", "discord:123456789012345678"),
  ).toBe(undefined);
});

test("runId の形が不正なら undefined を返す", () => {
  const upper = RUN_ID.toUpperCase();
  expect(
    parseSchedulerConversationId("discord", `discord:sched:${upper}::daily`),
  ).toBe(undefined);
  expect(
    parseSchedulerConversationId("discord", "discord:sched:abc::daily"),
  ).toBe(undefined);
});

test("名前が不正なら undefined を返す", () => {
  expect(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}::`),
  ).toBe(undefined);
  expect(
    parseSchedulerConversationId("discord", `discord:sched:${RUN_ID}::-a`),
  ).toBe(undefined);
});

test("isSchedulerName は規則に合う名前だけを真にする", () => {
  expect(isSchedulerName("morning")).toBe(true);
  expect(isSchedulerName("a_b:c-1")).toBe(true);
  expect(isSchedulerName("a/b")).toBe(false);
  expect(isSchedulerName("-a")).toBe(false);
  expect(isSchedulerName(" ")).toBe(false);
  expect(isSchedulerName("")).toBe(false);
});

test("isSchedulerConversationId は sched の接頭辞で始まる ID を真にする (旧形式も含む)", () => {
  expect(isSchedulerConversationId("discord", "discord:sched:x")).toBe(true);
  expect(
    isSchedulerConversationId("discord", `discord:sched:${RUN_ID}::a`),
  ).toBe(true);
  expect(isSchedulerConversationId("discord", "discord:task:x")).toBe(false);
  expect(isSchedulerConversationId("other", "discord:sched:x")).toBe(false);
});
