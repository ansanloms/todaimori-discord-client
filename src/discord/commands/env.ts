import type { Logger } from "../../logging/logging.ts";
import type { ResetOutcome } from "../../bridge/input.ts";
import type { SchedulerItem } from "../../server/schedulers.ts";
import type { ConversationStatus } from "../../status.ts";
import type { TaskRunResult } from "../../bridge/task.ts";
import type { DefinitionSummary } from "../../settings/load.ts";
import type { JoinResult, LeaveResult } from "../voice.ts";
import type { Place } from "../../settings/resolve.ts";

export type Env = {
  logger: Logger;
  idPrefix: string;
  // server の応答の status を返す。
  stopConversation: (id: string) => Promise<number>;
  // 会話を消して作り直す。reject しない。
  resetConversation: (place: Place) => Promise<ResetOutcome>;
  // 場所の会話の、手元で追っている状態と解決した設定。server へは問い合わせない。
  conversationStatus: (place: Place) => ConversationStatus;
  listSchedulers: () => Promise<{ status: number; items: SchedulerItem[] }>;
  // server の応答の status を返す。
  triggerScheduler: (id: string) => Promise<number>;
  // task を場所へ流す。reject しない。
  runTask: (name: string, place: Place) => Promise<TaskRunResult>;
  // 手元の task の名前と説明を、名前の辞書順で返す。
  listTasks: () => DefinitionSummary[];
  // 手元の定期実行の定義の名前と説明を、名前の辞書順で返す。server へは問い合わせない。
  listLocalSchedulers: () => DefinitionSummary[];
  // 実行者のいる VC に入る。reject しない。
  joinVoice: (userId: string) => Promise<JoinResult>;
  leaveVoice: () => Promise<LeaveResult>;
  // 応答の送信を試みた後 (送信に失敗した場合も含む) に呼ぶ。接続を閉じ、終了コード 1 で終わる。
  restart: () => void;
};
