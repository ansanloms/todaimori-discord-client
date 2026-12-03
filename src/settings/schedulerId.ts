import { randomUUID } from "node:crypto";

const SCHEDULER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:-]*$/;

// 定期実行の名前として使える文字列か。md のファイル名と、command の引数の両方で使う規則である。
export function isSchedulerName(name: string): boolean {
  return SCHEDULER_NAME_PATTERN.test(name);
}

// runId の長さ。crypto.randomUUID() の文字列 (8-4-4-4-12) である。
export const RUN_ID_LENGTH = 36;

// 小文字 hex と "-" だけで、":" を含まない。"sched:" の直後の最初の ":" までを runId と読める。
const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 定期実行の一時的な会話の、1 回の実行を区別する ID の部品。
export function newRunId(): string {
  return randomUUID();
}

// 一時的な会話の ID `<接頭辞>:sched:<runId>:<名前>`。
export function schedulerConversationId(
  idPrefix: string,
  runId: string,
  name: string,
): string {
  return `${idPrefix}:sched:${runId}:${name}`;
}

// schedulerConversationId の逆。新しい形式に分解できるときだけ値を返す。
// 移行前の固定 ID `<接頭辞>:sched:<名前>` と、ほかの形は undefined を返す。
export function parseSchedulerConversationId(
  idPrefix: string,
  id: string,
): { runId: string; name: string } | undefined {
  const head = `${idPrefix}:sched:`;
  if (!id.startsWith(head)) {
    return undefined;
  }
  const rest = id.slice(head.length);
  const separator = rest.indexOf(":");
  if (separator === -1) {
    return undefined;
  }
  const runId = rest.slice(0, separator);
  const name = rest.slice(separator + 1);
  if (!RUN_ID_PATTERN.test(runId) || !isSchedulerName(name)) {
    return undefined;
  }
  return { runId, name };
}
