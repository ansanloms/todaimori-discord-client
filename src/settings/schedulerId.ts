import { randomUUID } from "node:crypto";
import { DISCORD_ID_PATTERN } from "./discordId.ts";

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

// 一時的な会話 (定期実行と task) の、1 回の実行を区別する ID の部品。
export function newRunId(): string {
  return randomUUID();
}

// 一時的な会話の ID `<接頭辞>:<tag>:<runId>:<channel>:<名前>` の組み立て。定期実行 (sched) と task が共有する。
// channel は投稿先の channel ID で、無ければ空にする。名前は ":" を含みうるので最後に置く。
export function buildTemporaryConversationId(
  idPrefix: string,
  tag: string,
  runId: string,
  channel: string | undefined,
  name: string,
): string {
  return `${idPrefix}:${tag}:${runId}:${channel ?? ""}:${name}`;
}

// buildTemporaryConversationId の逆。分解できるときだけ値を返す。
// channel が空なら undefined を入れる。分解できなければ undefined を返す。
export function parseTemporaryConversationId(
  idPrefix: string,
  tag: string,
  id: string,
): { runId: string; channel: string | undefined; name: string } | undefined {
  const head = `${idPrefix}:${tag}:`;
  if (!id.startsWith(head)) {
    return undefined;
  }
  const rest = id.slice(head.length);
  const first = rest.indexOf(":");
  if (first === -1) {
    return undefined;
  }
  const runId = rest.slice(0, first);
  const afterRunId = rest.slice(first + 1);
  const second = afterRunId.indexOf(":");
  if (second === -1) {
    return undefined;
  }
  const channelPart = afterRunId.slice(0, second);
  const name = afterRunId.slice(second + 1);
  if (!RUN_ID_PATTERN.test(runId) || !isSchedulerName(name)) {
    return undefined;
  }
  if (channelPart === "") {
    return { runId, channel: undefined, name };
  }
  if (!DISCORD_ID_PATTERN.test(channelPart)) {
    return undefined;
  }
  return { runId, channel: channelPart, name };
}

// 一時的な会話の ID `<接頭辞>:sched:<runId>:<channel>:<名前>`。
// channel は投稿先の channel ID で、無ければ空にする。名前は ":" を含みうるので最後に置く。
export function schedulerConversationId(
  idPrefix: string,
  runId: string,
  channel: string | undefined,
  name: string,
): string {
  return buildTemporaryConversationId(idPrefix, "sched", runId, channel, name);
}

// schedulerConversationId の逆。新しい形式に分解できるときだけ値を返す。
// channel が空なら undefined を入れる。旧形式 (channel を持たない ID) とほかの形は、分解できなければ undefined を返す。
export function parseSchedulerConversationId(
  idPrefix: string,
  id: string,
): { runId: string; channel: string | undefined; name: string } | undefined {
  return parseTemporaryConversationId(idPrefix, "sched", id);
}

// 定期実行 (sched) の会話 ID の接頭辞で始まるか。旧形式の ID も含めて true になる。
export function isSchedulerConversationId(
  idPrefix: string,
  id: string,
): boolean {
  return id.startsWith(`${idPrefix}:sched:`);
}
