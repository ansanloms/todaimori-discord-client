export type Route =
  | { kind: "channel"; channelId: string }
  | { kind: "foreign" }
  | { kind: "scheduler" }
  | { kind: "invalid" };

// 会話 ID `<prefix>:<channelId>` から投稿先を決める。
// 数字でない ID を API へ送ると 4xx になり、無効な要求に数えられるので、ここで弾く。
export function routeConversation(
  idPrefix: string,
  conversationId: string,
): Route {
  const head = `${idPrefix}:`;
  if (!conversationId.startsWith(head)) {
    return { kind: "foreign" };
  }
  const rest = conversationId.slice(head.length);
  if (rest.startsWith("sched:")) {
    return { kind: "scheduler" };
  }
  if (/^\d+$/.test(rest)) {
    return { kind: "channel", channelId: rest };
  }
  return { kind: "invalid" };
}
