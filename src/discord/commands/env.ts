import type { Logger } from "../../logger.ts";
import type { ReloadOutcome } from "../../reload.ts";
import type { SchedulerItem } from "../../server/schedulers.ts";

export type Env = {
  logger: Logger;
  idPrefix: string;
  // server の応答の status を返す。
  stopConversation: (id: string) => Promise<number>;
  reload: () => Promise<ReloadOutcome>;
  listSchedulers: () => Promise<{ status: number; items: SchedulerItem[] }>;
  // server の応答の status を返す。
  triggerScheduler: (id: string) => Promise<number>;
};

// thread の中で打った場合、channelId は thread の ID になる。
// thread は親 channel とは別の会話として扱うので、そのまま会話 ID に使う。
export function conversationId(idPrefix: string, channelId: string): string {
  return `${idPrefix}:${channelId}`;
}
