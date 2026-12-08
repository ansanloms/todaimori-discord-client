// テスト用。非同期の連鎖が進み切るまでの待ち。

// setImmediate を 20 回挟み、タイマや I/O を含む連鎖を進める。
export async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

// マイクロタスクを 20 回進める。実時間には頼らない。
export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}
