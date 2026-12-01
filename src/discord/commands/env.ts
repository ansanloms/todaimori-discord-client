import type { Logger } from "../../logger.ts";
import type { ReloadOutcome } from "../../reload.ts";
import type { ResetOutcome } from "../../bridge/input.ts";
import type { SchedulerItem } from "../../server/schedulers.ts";
import type { Place } from "../../settings/resolve.ts";

export type Env = {
  logger: Logger;
  idPrefix: string;
  // server の応答の status を返す。
  stopConversation: (id: string) => Promise<number>;
  // 会話を消して作り直す。reject しない。
  resetConversation: (place: Place) => Promise<ResetOutcome>;
  reload: () => Promise<ReloadOutcome>;
  listSchedulers: () => Promise<{ status: number; items: SchedulerItem[] }>;
  // server の応答の status を返す。
  triggerScheduler: (id: string) => Promise<number>;
};
