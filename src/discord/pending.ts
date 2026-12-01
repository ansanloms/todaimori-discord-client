import { randomBytes } from "node:crypto";
import type { Approval } from "../server/state.ts";

export type PendingEntry = {
  kind: "approval";
  key: string;
  approval: Approval;
  conversationId: string;
  channelId: string;
  // 投稿が済んだら入る。
  messageId?: string;
};

export type NewPendingEntry = Omit<PendingEntry, "key" | "messageId">;

export type PendingTableOptions = {
  // 鍵の発行。テストで差し替える。
  randomKey?: () => string;
};

export type PendingTable = {
  add(entry: NewPendingEntry): string;
  get(key: string): PendingEntry | undefined;
  findByServerId(
    kind: PendingEntry["kind"],
    id: string,
  ): PendingEntry | undefined;
  setMessageId(key: string, messageId: string): void;
  delete(key: string): void;
};

// Discord に出した投稿と server の要求の対応表。メモリだけに持ち、SSE を繋ぎ直しても捨てない。
export function createPendingTable(
  options: PendingTableOptions = {},
): PendingTable {
  const randomKey = options.randomKey ?? (() => randomBytes(4).toString("hex"));
  const entries = new Map<string, PendingEntry>();
  // 種別ごとに分ける。承認と質問で server の id の名前空間が別なため。
  const serverIds = new Map<PendingEntry["kind"], Map<string, string>>();

  const index = (kind: PendingEntry["kind"]) => {
    let found = serverIds.get(kind);
    if (found === undefined) {
      found = new Map();
      serverIds.set(kind, found);
    }
    return found;
  };

  return {
    add(entry) {
      let key = randomKey();
      while (entries.has(key)) {
        key = randomKey();
      }
      entries.set(key, { ...entry, key });
      index(entry.kind).set(entry.approval.id, key);
      return key;
    },
    get(key) {
      return entries.get(key);
    },
    findByServerId(kind, id) {
      const key = index(kind).get(id);
      return key === undefined ? undefined : entries.get(key);
    },
    setMessageId(key, messageId) {
      const entry = entries.get(key);
      if (entry !== undefined) {
        entry.messageId = messageId;
      }
    },
    delete(key) {
      const entry = entries.get(key);
      if (entry === undefined) {
        return;
      }
      entries.delete(key);
      const ids = index(entry.kind);
      // 同じ id で別の鍵が入り直していたら、その索引は消さない。
      if (ids.get(entry.approval.id) === key) {
        ids.delete(entry.approval.id);
      }
    },
  };
}
