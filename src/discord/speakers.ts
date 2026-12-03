import type { ServerEvent } from "../server/events.ts";

// enqueue が返す印。cancel でその入力の分だけを取り除くのに使う。
export type SpeakerToken = number;

export type Speakers = {
  // 会話へ送る入力 1 件ぶんの宛先を末尾に積む。userId が undefined なら、その入力への返信には mention を付けない。
  enqueue(conversationId: string, userId: string | undefined): SpeakerToken;
  // 積んだ入力が server へ届かなかったときに、その 1 件だけを取り除く。既に無ければ何もしない。
  cancel(conversationId: string, token: SpeakerToken): void;
  // いま実行中の入力 (先頭) の宛先。積まれていない、または宛先なしなら undefined。
  get(conversationId: string): string | undefined;
  // その会話の分を全部捨てる。server が待ち行列を捨てる操作 (reset) で呼ぶ。
  clear(conversationId: string): void;
  // 全件捨てる。接続のたびに呼ぶ。
  reset(): void;
  // 同期で返す。conversation.idle で、その会話の先頭を外す。
  onEvent(event: ServerEvent): void;
};

type Entry = { token: SpeakerToken; userId: string | undefined };

// 会話ごとに、server へ送った入力の宛先を FIFO で持つ。返信の先頭で mention する相手を決めるのに使う。メモリだけに持つ。
// server は入力 1 件を run 1 回として FIFO で処理し、run の間に必ず conversation.idle を流す。
// conversation.running は run の途中でも再び流れるので、境目には使わない。
export function createSpeakers(): Speakers {
  const queues = new Map<string, Entry[]>();
  let next = 0;
  return {
    enqueue: (conversationId, userId) => {
      const token = next++;
      const queue = queues.get(conversationId);
      if (queue === undefined) {
        queues.set(conversationId, [{ token, userId }]);
      } else {
        queue.push({ token, userId });
      }
      return token;
    },
    cancel: (conversationId, token) => {
      const queue = queues.get(conversationId);
      if (queue === undefined) {
        return;
      }
      const index = queue.findIndex((entry) => entry.token === token);
      if (index === -1) {
        return;
      }
      queue.splice(index, 1);
      if (queue.length === 0) {
        queues.delete(conversationId);
      }
    },
    get: (conversationId) => queues.get(conversationId)?.[0]?.userId,
    clear: (conversationId) => {
      queues.delete(conversationId);
    },
    reset: () => {
      queues.clear();
    },
    onEvent: (event) => {
      if (event.type !== "conversation.idle") {
        return;
      }
      const id = event.conversation.id;
      const queue = queues.get(id);
      if (queue === undefined) {
        return;
      }
      queue.shift();
      if (queue.length === 0) {
        queues.delete(id);
      }
    },
  };
}
