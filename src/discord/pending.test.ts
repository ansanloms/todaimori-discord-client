import assert from "node:assert/strict";
import { test } from "node:test";
import type { Approval, Question } from "../server/state.ts";
import { createPendingTable } from "./pending.ts";
import type { PendingEntry } from "./pending.ts";

function approval(id: string): Approval {
  return {
    id,
    conversation: { id: "discord:100", config: {} as never },
    toolName: "Bash",
    input: {},
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
  };
}

// 項目が承認なら、その server の id。
const approvalId = (entry: PendingEntry | undefined) =>
  entry?.kind === "approval" ? entry.approval.id : undefined;

const base = (id: string) => ({
  kind: "approval" as const,
  approval: approval(id),
  conversationId: "discord:100",
  channelId: "100",
});

test("追加すると鍵と server の id の両方で引ける", () => {
  const table = createPendingTable();
  const key = table.add(base("a1"));
  assert.match(key, /^[0-9a-f]{8}$/);
  assert.equal(approvalId(table.get(key)), "a1");
  assert.equal(table.findByServerId("approval", "a1")?.key, key);
  assert.equal(table.get(key)?.messageId, undefined);
});

test("setMessageId で投稿のメッセージ ID が入る", () => {
  const table = createPendingTable();
  const key = table.add(base("a1"));
  table.setMessageId(key, "m1");
  assert.equal(table.get(key)?.messageId, "m1");
  // 消えた項目への設定は何も起こさない。
  table.delete(key);
  table.setMessageId(key, "m2");
  assert.equal(table.get(key), undefined);
});

test("鍵が衝突したら引き直す", () => {
  const keys = ["same", "same", "other"];
  const table = createPendingTable({ randomKey: () => keys.shift() ?? "x" });
  assert.equal(table.add(base("a1")), "same");
  assert.equal(table.add(base("a2")), "other");
  assert.equal(approvalId(table.get("same")), "a1");
});

test("削除すると鍵と id の索引が消える", () => {
  const table = createPendingTable();
  const key = table.add(base("a1"));
  table.delete(key);
  assert.equal(table.get(key), undefined);
  assert.equal(table.findByServerId("approval", "a1"), undefined);
  // 存在しない鍵の削除は何も起こさない。
  table.delete(key);
});

test("同じ server の id で入り直していれば、古い鍵の削除で索引を消さない", () => {
  const keys = ["k1", "k2"];
  const table = createPendingTable({ randomKey: () => keys.shift() ?? "x" });
  table.add(base("a1"));
  table.add(base("a1"));
  table.delete("k1");
  assert.equal(table.get("k1"), undefined);
  assert.equal(table.findByServerId("approval", "a1")?.key, "k2");
});

const question = (id: string): Question => ({
  id,
  conversation: { id: "discord:100", config: {} as never },
  questions: [
    {
      question: "どれ",
      header: "h",
      options: [
        { label: "a", description: "" },
        { label: "b", description: "" },
      ],
      multiSelect: false,
    },
  ],
  requestedAt: "2030-01-01T00:00:00Z",
  expiresAt: "2030-01-01T00:10:00Z",
});

const questionBase = (id: string) => ({
  kind: "question" as const,
  question: question(id),
  draft: [{ selected: [], text: "" }],
  conversationId: "discord:100",
  channelId: "100",
});

test("質問の項目は鍵と server の id の両方で引ける", () => {
  const table = createPendingTable();
  const key = table.add(questionBase("s1"));
  const entry = table.findByServerId("question", "s1");
  assert.equal(entry?.key, key);
  assert.equal(entry?.kind, "question");
  table.delete(key);
  assert.equal(table.findByServerId("question", "s1"), undefined);
});

test("承認と質問は同じ id でも混ざらない", () => {
  const table = createPendingTable();
  const approvalKey = table.add(base("same"));
  const questionKey = table.add(questionBase("same"));
  assert.equal(table.findByServerId("approval", "same")?.key, approvalKey);
  assert.equal(table.findByServerId("question", "same")?.key, questionKey);
  table.delete(questionKey);
  assert.equal(table.findByServerId("approval", "same")?.key, approvalKey);
});

test("setDraft は質問の入力中の答えを置き換える", () => {
  const table = createPendingTable();
  const key = table.add(questionBase("s1"));
  table.setDraft(key, [{ selected: [1], text: "x" }]);
  const entry = table.get(key);
  assert.deepEqual(entry?.kind === "question" ? entry.draft : undefined, [
    { selected: [1], text: "x" },
  ]);
  // 承認の項目と、消えた項目には何も起こさない。
  const approvalKey = table.add(base("a1"));
  table.setDraft(approvalKey, []);
  table.delete(key);
  table.setDraft(key, []);
  assert.equal(table.get(key), undefined);
});

test("list は全項目を返し、削除した項目は含まない", () => {
  const table = createPendingTable();
  assert.deepEqual(table.list(), []);
  const a = table.add(base("a1"));
  const q = table.add({
    kind: "question",
    question: question("q1"),
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  assert.deepEqual(
    table
      .list()
      .map((entry) => entry.key)
      .sort(),
    [a, q].sort(),
  );
  table.delete(a);
  assert.deepEqual(
    table.list().map((entry) => entry.key),
    [q],
  );
});
