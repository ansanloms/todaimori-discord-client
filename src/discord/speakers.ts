import type { ServerEvent } from "../server/events.ts";

export type Speakers = {
  // 会話へ送る入力 1 件の宛先を登録し、server へ送る correlationId を返す。
  register(conversationId: string, userId: string): string;
  // 登録した入力が server へ届かなかったときに、その 1 件だけを取り除く。既に無ければ何もしない。
  cancel(correlationId: string): void;
  // correlationId に対応する宛先。undefined (付かない入力) や未登録なら undefined。
  get(correlationId: string | undefined): string | undefined;
  // 入力 1 件の最初の返信でだけ宛先を返す。2 回目以降は undefined。分は conversation.idle まで残す。
  take(correlationId: string | undefined): string | undefined;
  // 同期で返す。correlationId 付きの conversation.idle で、その分を消す。
  onEvent(event: ServerEvent): void;
};

type Entry = { conversationId: string; userId: string; taken: boolean };

// 返信の先頭で mention する相手を、server へ送った入力の correlationId で引けるようにする。メモリだけに持つ。
// server は correlationId を解釈せず、その入力が起こした実行のイベントに載せて返す。
export function createSpeakers(): Speakers {
  const entries = new Map<string, Entry>();
  return {
    register: (conversationId, userId) => {
      const correlationId = crypto.randomUUID();
      entries.set(correlationId, { conversationId, userId, taken: false });
      return correlationId;
    },
    cancel: (correlationId) => {
      entries.delete(correlationId);
    },
    get: (correlationId) =>
      correlationId === undefined
        ? undefined
        : entries.get(correlationId)?.userId,
    take: (correlationId) => {
      const entry =
        correlationId === undefined ? undefined : entries.get(correlationId);
      if (entry === undefined || entry.taken) {
        return undefined;
      }
      entry.taken = true;
      return entry.userId;
    },
    onEvent: (event) => {
      if (
        event.type === "conversation.idle" &&
        event.correlationId !== undefined
      ) {
        entries.delete(event.correlationId);
      }
    },
  };
}
