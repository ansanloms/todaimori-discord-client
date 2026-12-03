import type { Logger } from "../logger.ts";
import { DISCORD_ID_PATTERN } from "../settings/discordId.ts";
import { parseSchedulerConversationId } from "../settings/schedulerId.ts";

export type Route =
  | { kind: "channel"; channelId: string }
  | { kind: "foreign" }
  // name は新しい形式の ID から分解できたときだけ入る。移行前の固定 ID には入らない。
  | { kind: "scheduler"; name?: string }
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
    const parsed = parseSchedulerConversationId(idPrefix, conversationId);
    return parsed === undefined
      ? { kind: "scheduler" }
      : { kind: "scheduler", name: parsed.name };
  }
  if (DISCORD_ID_PATTERN.test(rest)) {
    return { kind: "channel", channelId: rest };
  }
  return { kind: "invalid" };
}

// routeConversation の結果が channel ならその ID を返す。
// foreign・scheduler は dropped を debug で、invalid は invalid を warn で出して undefined を返す。
export function channelIdOrSkip(
  logger: Logger,
  idPrefix: string,
  conversationId: string,
  messages: { dropped: string; invalid: string },
): string | undefined {
  const route = routeConversation(idPrefix, conversationId);
  if (route.kind === "foreign" || route.kind === "scheduler") {
    logger.debug(messages.dropped, {
      "todaimori.conversation.id": conversationId,
      "todaimori.conversation.route": route.kind,
    });
    return undefined;
  }
  if (route.kind === "invalid") {
    logger.warn(messages.invalid, {
      "todaimori.conversation.id": conversationId,
    });
    return undefined;
  }
  return route.channelId;
}
