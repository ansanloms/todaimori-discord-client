import type { Logger } from "../logging/logging.ts";
import { DISCORD_ID_PATTERN } from "../settings/discordId.ts";
import { parseSchedulerConversationId } from "../settings/schedulerId.ts";
import { parseTaskConversationId } from "../settings/taskId.ts";

export type Route =
  | { kind: "channel"; channelId: string }
  | { kind: "foreign" }
  | { kind: "scheduler" }
  | { kind: "invalid" };

// 会話 ID `<prefix>:<channelId>` から投稿先を決める。
// 数字でない ID を API へ送ると 4xx になり、無効な要求に数えられるので、ここで弾く。
// `<prefix>:sched:<runId>:<channel>:<名前>` は ID に入った channel へ投稿する。
// channel が空の ID と、分解できない ID (旧形式) は scheduler にする。
// `<prefix>:task:<runId>:<channel>:<名前>` も ID に入った channel へ投稿する。分解できなければ invalid にする。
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
    if (parsed?.channel === undefined) {
      return { kind: "scheduler" };
    }
    return { kind: "channel", channelId: parsed.channel };
  }
  if (rest.startsWith("task:")) {
    const parsed = parseTaskConversationId(idPrefix, conversationId);
    if (parsed === undefined) {
      return { kind: "invalid" };
    }
    return { kind: "channel", channelId: parsed.channel };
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
