import type { Logger } from "../logger.ts";
import { DISCORD_ID_PATTERN } from "../settings/discordId.ts";

export type Route =
  | { kind: "channel"; channelId: string }
  | { kind: "foreign" }
  | { kind: "scheduler" }
  | { kind: "invalid" };

// 定期実行の名前から、一時的な会話の投稿先の channel ID を引く。無ければ undefined。
export type SchedulerChannelResolver = (name: string) => string | undefined;

// 会話 ID `<prefix>:<channelId>` から投稿先を決める。
// 数字でない ID を API へ送ると 4xx になり、無効な要求に数えられるので、ここで弾く。
// `<prefix>:sched:<名前>` は schedulerChannel が channel を返せばその channel へ、返さなければ scheduler にする。
// 名前は `sched:` より後ろすべてで、":" を含みうる。
export function routeConversation(
  idPrefix: string,
  conversationId: string,
  schedulerChannel?: SchedulerChannelResolver,
): Route {
  const head = `${idPrefix}:`;
  if (!conversationId.startsWith(head)) {
    return { kind: "foreign" };
  }
  const rest = conversationId.slice(head.length);
  if (rest.startsWith("sched:")) {
    const channelId = schedulerChannel?.(rest.slice("sched:".length));
    if (channelId !== undefined) {
      return { kind: "channel", channelId };
    }
    return { kind: "scheduler" };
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
  schedulerChannel?: SchedulerChannelResolver,
): string | undefined {
  const route = routeConversation(idPrefix, conversationId, schedulerChannel);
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
