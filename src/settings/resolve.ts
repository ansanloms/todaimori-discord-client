import type { ConversationSettings, Settings } from "./load.ts";

export type Place =
  | { kind: "channel"; channelId: string }
  | { kind: "thread"; threadId: string; parentId: string | null };

export type ResolvedConversation = {
  model: string;
  effort: string;
  trigger: "all" | "mention";
  systemPrompt?: string;
};

// 場所に対応する個別ファイルを引く。thread は親の channel の thread 用ファイルだけを見る。
function findOwn(
  conversations: Settings["conversations"],
  place: Place,
): ConversationSettings | undefined {
  if (place.kind === "channel") {
    return conversations.channels.get(place.channelId);
  }
  return place.parentId === null
    ? undefined
    : conversations.threads.get(place.parentId);
}

// general と個別ファイルを合わせた設定を返す。値は個別ファイルを優先する。
export function resolveConversation(
  conversations: Settings["conversations"],
  place: Place,
): ResolvedConversation {
  const { general } = conversations;
  const own = findOwn(conversations, place);

  const resolved: ResolvedConversation = {
    model: own?.model ?? general.model,
    effort: own?.effort ?? general.effort,
    trigger: own?.trigger ?? general.trigger ?? "mention",
  };
  // body は読み込み時に trim 済みである。空でないものだけを空行でつなぐ。
  const systemPrompt = [general.body, own?.body ?? ""]
    .filter((body) => body !== "")
    .join("\n\n");
  if (systemPrompt !== "") {
    resolved.systemPrompt = systemPrompt;
  }
  return resolved;
}

// general・channels・threads のどれかが trigger: "all" を持つか。
export function usesTriggerAll(
  conversations: Settings["conversations"],
): boolean {
  return [
    conversations.general,
    ...conversations.channels.values(),
    ...conversations.threads.values(),
  ].some((settings) => settings.trigger === "all");
}
