// start の結果を ms まで待つ。超えたら "timeout" を返し、start の処理は中断しない。
export async function raceTimeout<T>(
  ms: number,
  start: () => Promise<T>,
): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([start(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
