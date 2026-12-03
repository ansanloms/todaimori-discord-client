import type { ServerEvent } from "@ansanloms/todaimori-server";
import { parseInstant } from "../time.ts";

export type Approval = Extract<
  ServerEvent,
  { type: "approval.requested" }
>["approval"];
export type Question = Extract<
  ServerEvent,
  { type: "question.requested" }
>["question"];

export type EventStateOptions = {
  // 現在時刻。既定は Temporal.Now.instant。テストで差し替える。
  now?: () => Temporal.Instant;
};

export type ApplyResult = { duplicate: boolean };

export type EventState = {
  // 接続ごとに捨てる状態を空にする。扱い済みの ID は残す。
  reset(): void;
  apply(event: ServerEvent): ApplyResult;
  isBusy(conversationId: string): boolean;
  pendingApprovals(): Approval[];
  pendingQuestions(): Question[];
};

// server と client の時計のずれへの余裕。期限を過ぎてもこの間は ID を覚えておく。
const SEEN_GRACE = Temporal.Duration.from({ seconds: 60 });

// イベントから導く手元の状態を持つ。
// 待っている状態 (running・承認・質問) は接続ごとに捨て、扱い済みの ID は接続をまたいで残す。
// subscribeEvents は handler の Promise を待たないので、届いた順に当てるため同期だけで書く。
export function createEventState(options: EventStateOptions = {}): EventState {
  const now = options.now ?? (() => Temporal.Now.instant());

  const running = new Set<string>();
  const approvals = new Map<string, Approval>();
  const questions = new Map<string, Question>();
  // 扱い済みの ID -> 期限。読めない期限は undefined。承認と質問で ID の名前空間を分ける。
  const seenApprovals = new Map<string, Temporal.Instant | undefined>();
  const seenQuestions = new Map<string, Temporal.Instant | undefined>();

  // 切断中に resolved / rejected を取りこぼすと ID が残り続ける。
  // 期限を過ぎた要求は server に残らず再現されないので、覚えておく必要が無い。
  // 期限が読めない (undefined の) ID は、時刻では消えない。
  const sweep = (seen: Map<string, Temporal.Instant | undefined>) => {
    const current = now();
    for (const [id, expiresAt] of seen) {
      if (
        expiresAt !== undefined &&
        Temporal.Instant.compare(current.subtract(SEEN_GRACE), expiresAt) > 0
      ) {
        seen.delete(id);
      }
    }
  };

  const markSeen = (
    seen: Map<string, Temporal.Instant | undefined>,
    id: string,
    expiresAt: string,
  ) => {
    sweep(seen);
    const duplicate = seen.has(id);
    if (!duplicate) {
      seen.set(id, parseInstant(expiresAt));
    }
    return { duplicate };
  };

  return {
    reset() {
      running.clear();
      approvals.clear();
      questions.clear();
      sweep(seenApprovals);
      sweep(seenQuestions);
    },
    apply(event) {
      switch (event.type) {
        case "conversation.running":
          running.add(event.conversation.id);
          return { duplicate: false };
        case "conversation.idle":
          running.delete(event.conversation.id);
          return { duplicate: false };
        case "approval.requested": {
          // 重複でも入れる。reset の後に状態を復元するため。
          approvals.set(event.approval.id, event.approval);
          return markSeen(
            seenApprovals,
            event.approval.id,
            event.approval.expiresAt,
          );
        }
        case "approval.resolved":
        case "approval.rejected":
          approvals.delete(event.approval.id);
          seenApprovals.delete(event.approval.id);
          return { duplicate: false };
        case "question.requested": {
          questions.set(event.question.id, event.question);
          return markSeen(
            seenQuestions,
            event.question.id,
            event.question.expiresAt,
          );
        }
        case "question.resolved":
        case "question.rejected":
          questions.delete(event.question.id);
          seenQuestions.delete(event.question.id);
          return { duplicate: false };
        default:
          return { duplicate: false };
      }
    },
    isBusy(conversationId) {
      if (running.has(conversationId)) {
        return true;
      }
      for (const approval of approvals.values()) {
        if (approval.conversation.id === conversationId) {
          return true;
        }
      }
      for (const question of questions.values()) {
        if (question.conversation.id === conversationId) {
          return true;
        }
      }
      return false;
    },
    pendingApprovals() {
      return [...approvals.values()];
    },
    pendingQuestions() {
      return [...questions.values()];
    },
  };
}
