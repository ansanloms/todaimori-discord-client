import {
  buildTemporaryConversationId,
  parseTemporaryConversationId,
} from "./schedulerId.ts";

const TASK_TAG = "task";

// task の一時的な会話の ID `<接頭辞>:task:<runId>:<channel>:<名前>`。
// channel は task を打った場所の ID で、必須である。名前は ":" を含みうるので最後に置く。
export function taskConversationId(
  idPrefix: string,
  runId: string,
  channel: string,
  name: string,
): string {
  return buildTemporaryConversationId(idPrefix, TASK_TAG, runId, channel, name);
}

// taskConversationId の逆。分解できるときだけ値を返す。channel が空の ID は分解できない扱いにする。
export function parseTaskConversationId(
  idPrefix: string,
  id: string,
): { runId: string; channel: string; name: string } | undefined {
  const parsed = parseTemporaryConversationId(idPrefix, TASK_TAG, id);
  if (parsed === undefined || parsed.channel === undefined) {
    return undefined;
  }
  return { runId: parsed.runId, channel: parsed.channel, name: parsed.name };
}

// task の一時的な会話の ID か。形が合うものだけを true にする。
export function isTaskConversationId(idPrefix: string, id: string): boolean {
  return parseTaskConversationId(idPrefix, id) !== undefined;
}
