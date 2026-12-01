import { randomBytes } from "node:crypto";
import type { Approval, Question } from "../server/state.ts";

// 質問ごとの入力中の答え。添字は `options` の位置。`text` は空文字が「無し」。
export type DraftItem = { selected: number[]; text: string };
export type Draft = DraftItem[];

type EntryBase = {
  key: string;
  conversationId: string;
  channelId: string;
  // 投稿が済んだら入る。
  messageId?: string;
};

export type PendingEntry =
  | (EntryBase & { kind: "approval"; approval: Approval })
  | (EntryBase & { kind: "question"; question: Question; draft: Draft });

export type NewPendingEntry =
  | Omit<Extract<PendingEntry, { kind: "approval" }>, "key" | "messageId">
  | Omit<Extract<PendingEntry, { kind: "question" }>, "key" | "messageId">;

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
  // 質問の入力中の答えを置き換える。質問以外の項目には何もしない。
  setDraft(key: string, draft: Draft): void;
  delete(key: string): void;
  // 全項目の写し。列挙の最中に項目を消しても影響しない。
  list(): PendingEntry[];
};

// server が発行した要求の id。
function serverId(entry: PendingEntry | NewPendingEntry): string {
  return entry.kind === "approval" ? entry.approval.id : entry.question.id;
}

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
      index(entry.kind).set(serverId(entry), key);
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
    setDraft(key, draft) {
      const entry = entries.get(key);
      if (entry !== undefined && entry.kind === "question") {
        entry.draft = draft;
      }
    },
    list() {
      return [...entries.values()];
    },
    delete(key) {
      const entry = entries.get(key);
      if (entry === undefined) {
        return;
      }
      entries.delete(key);
      const ids = index(entry.kind);
      // 同じ id で別の鍵が入り直していたら、その索引は消さない。
      if (ids.get(serverId(entry)) === key) {
        ids.delete(serverId(entry));
      }
    },
  };
}
