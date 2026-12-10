import path from "node:path";
import type { EventState } from "./server/state.ts";
import type { PermissionMode, Settings } from "./settings/load.ts";
import {
  conversationId,
  findOwn,
  resolveConversation,
} from "./settings/resolve.ts";
import type { Place } from "./settings/resolve.ts";

export type ConversationStatus = {
  conversationId: string;
  state: "idle" | "running" | "waiting";
  approvalCount: number;
  questionCount: number;
  model: string;
  effort: string;
  permissionMode?: PermissionMode;
  trigger: "all" | "mention";
  // 読んだ設定のファイル。設定ディレクトリからの相対パスで、general、個別の順に並べる。
  files: string[];
  restartRequired: boolean;
};

// 場所の会話について、手元で追っている状態と、解決した設定をまとめる。server へは問い合わせない。
export function conversationStatus(
  deps: {
    idPrefix: string;
    configDir: string;
    conversations: Settings["conversations"];
    state: Pick<EventState, "isBusy" | "pendingApprovals" | "pendingQuestions">;
    restartRequired: boolean;
  },
  place: Place,
): ConversationStatus {
  const id = conversationId(deps.idPrefix, place);
  const approvalCount = deps.state
    .pendingApprovals()
    .filter((approval) => approval.conversation.id === id).length;
  const questionCount = deps.state
    .pendingQuestions()
    .filter((question) => question.conversation.id === id).length;
  // 承認や質問を待つ会話は running ではなく、答えを待つ状態として扱う。
  const state =
    approvalCount + questionCount > 0
      ? "waiting"
      : deps.state.isBusy(id)
        ? "running"
        : "idle";

  const resolved = resolveConversation(deps.conversations, place);
  const own = findOwn(deps.conversations, place);
  const vc =
    place.kind === "channel" && place.voice ? deps.conversations.vc : null;
  const files = [deps.conversations.general.path, vc?.path, own?.path]
    .filter((p): p is string => p !== undefined)
    .map((p) => path.relative(deps.configDir, p));

  const result: ConversationStatus = {
    conversationId: id,
    state,
    approvalCount,
    questionCount,
    model: resolved.model,
    effort: resolved.effort,
    trigger: resolved.trigger,
    files,
    restartRequired: deps.restartRequired,
  };
  if (resolved.permissionMode !== undefined) {
    result.permissionMode = resolved.permissionMode;
  }
  return result;
}
