// task を渡した順に 1 件ずつ走らせる関数を作る。戻り値は task の結果と同じ。
export function createSerial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task);
    // task が reject してもキューを止めない。
    tail = run.catch(() => {});
    return run;
  };
}
