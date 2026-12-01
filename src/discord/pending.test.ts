import assert from "node:assert/strict";
import { test } from "node:test";
import type { Approval } from "../server/state.ts";
import { createPendingTable } from "./pending.ts";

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
  assert.equal(table.get(key)?.approval.id, "a1");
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
  assert.equal(table.get("same")?.approval.id, "a1");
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
