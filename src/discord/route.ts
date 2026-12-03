import type { Logger } from "../logger.ts";
import { DISCORD_ID_PATTERN } from "../settings/discordId.ts";
import { parseSchedulerConversationId } from "../settings/schedulerId.ts";

export type Route =
  | { kind: "channel"; channelId: string }
  | { kind: "foreign" }
  // name は新しい形式の ID から分解できたときだけ入る。移行前の固定 ID には入らない。
  | { kind: "scheduler"; name?: string }
  | { kind: "invalid" };

// 定期実行の名前から、一時的な会話の投稿先の channel ID を引く。無ければ undefined。
export type SchedulerChannelResolver = (name: string) => string | undefined;

// 会話 ID `<prefix>:<channelId>` から投稿先を決める。
// 数字でない ID を API へ送ると 4xx になり、無効な要求に数えられるので、ここで弾く。
// `<prefix>:sched:<runId>:<名前>` は schedulerChannel が名前から channel を返せばその channel へ、返さなければ scheduler にする。
// 名前は runId の後ろすべてで、":" を含みうる。分解できない ID (旧形式) は resolver を呼ばず scheduler にする。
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
    const parsed = parseSchedulerConversationId(idPrefix, conversationId);
    if (parsed === undefined) {
      return { kind: "scheduler" };
    }
    const channelId = schedulerChannel?.(parsed.name);
    if (channelId !== undefined) {
      return { kind: "channel", channelId };
    }
    return { kind: "scheduler", name: parsed.name };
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
