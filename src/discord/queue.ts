export type SerialQueue = {
  // 受け付けたら true。close() の後は受け付けず false を返す。
  push(key: string, task: () => Promise<void>): boolean;
  close(timeoutMs: number): Promise<{ timedOut: boolean; pending: number }>;
};

// 同じ key の task は push した順に 1 件ずつ走らせ、別の key は並行に走らせる。
export function createSerialQueue(): SerialQueue {
  const tails = new Map<string, Promise<void>>();
  let pending = 0;
  let closed = false;
  let abandoned = false;

  const push = (key: string, task: () => Promise<void>) => {
    if (closed) {
      return false;
    }
    pending += 1;
    const previous = tails.get(key) ?? Promise.resolve();
    const tail: Promise<void> = previous
      .then(async () => {
        if (abandoned) {
          return;
        }
        try {
          await task();
        } catch {
          // task の失敗は呼び出し側が task の中で受ける。ここでは次の task を止めないためだけに握る。
        }
      })
      .finally(() => {
        pending -= 1;
        if (tails.get(key) === tail) {
          tails.delete(key);
        }
      });
    tails.set(key, tail);
    return true;
  };

  const close = async (timeoutMs: number) => {
    closed = true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    });
    const drained = Promise.all(tails.values()).then(() => false);
    const timedOut = await Promise.race([drained, timeout]);
    clearTimeout(timer);
    if (timedOut) {
      // 実行中の task の完了は待たない。まだ始まっていない task は以後も走らせない。
      const remaining = pending;
      abandoned = true;
      return { timedOut: true, pending: remaining };
    }
    return { timedOut: false, pending: 0 };
  };

  return { push, close };
}
