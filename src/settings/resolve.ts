import type { ConversationSettings, PermissionMode, Settings } from "./load.ts";

export type Place =
  | { kind: "channel"; channelId: string }
  | { kind: "thread"; threadId: string; parentId: string | null };

// thread かどうかと、thread の親を channel から決める。発言と slash command で共有する規則である。
// channel が null・undefined (cache に無い) なら channel として扱う。
export function placeOf(
  channelId: string,
  channel: { isThread(): boolean; parentId?: string | null } | null | undefined,
): Place {
  if (channel?.isThread()) {
    return {
      kind: "thread",
      threadId: channelId,
      parentId: channel.parentId ?? null,
    };
  }
  return { kind: "channel", channelId };
}

// thread の中で打った場合、channelId は thread の ID になる。
// thread は親 channel とは別の会話として扱うので、threadId を会話 ID に使う。
export function conversationId(idPrefix: string, place: Place): string {
  return `${idPrefix}:${
    place.kind === "thread" ? place.threadId : place.channelId
  }`;
}

// server の scheduler の ID。会話の ID (<prefix>:<channelId>) と同じ接頭辞の形に揃える。
export function schedulerId(idPrefix: string, name: string): string {
  return `${idPrefix}:${name}`;
}

export type ResolvedConversation = {
  model: string;
  effort: string;
  trigger: "all" | "mention";
  // 返信の先頭に発話者への mention を付けるか。
  mention: boolean;
  // 個別ファイルが在れば individual、無ければ general。ログにだけ使い、server へは送らない。
  source: "general" | "individual";
  systemPrompt?: string;
  permissionMode?: PermissionMode;
};

// 場所に対応する個別ファイルを引く。thread は親の channel の thread 用ファイルだけを見る。
export function findOwn(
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
    mention: own?.mention ?? general.mention ?? true,
    source: own === undefined ? "general" : "individual",
  };
  // body は読み込み時に trim 済みである。空でないものだけを空行でつなぐ。
  const bodies =
    own?.general === false ? [own.body] : [general.body, own?.body ?? ""];
  const systemPrompt = bodies.filter((body) => body !== "").join("\n\n");
  if (systemPrompt !== "") {
    resolved.systemPrompt = systemPrompt;
  }
  const permissionMode = own?.permissionMode ?? general.permissionMode;
  if (permissionMode !== undefined) {
    resolved.permissionMode = permissionMode;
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
