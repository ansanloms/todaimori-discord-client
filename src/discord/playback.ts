// 再生の成否を、player の状態の遷移と error から決める。同時に扱うのは 1 つ。
export function createPlayback() {
  let release: ((played: boolean) => void) | null = null;
  let started = false;
  let failed = false;

  // 再生中の分を解決する。Playing に達していないか、error が出ていれば false。
  const idle = () => {
    release?.(started && !failed);
    release = null;
  };

  return {
    // 次の再生を始める前に呼ぶ。前の分は解決する。
    begin: (): Promise<boolean> => {
      idle();
      started = false;
      failed = false;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    playing: () => {
      started = true;
    },
    fail: () => {
      failed = true;
    },
    idle,
  };
}
