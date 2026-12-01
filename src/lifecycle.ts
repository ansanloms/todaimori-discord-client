import type { Logger } from "./logger.ts";

export type LifecycleOptions = {
  login(): Promise<void>;
  subscribe(): { close(): Promise<void> };
  // 購読を閉じた後、client を破棄する前に呼ぶ。送信待ちを流し切る。
  drain?(): Promise<void>;
  destroy(): Promise<void>;
  logger: Logger;
  // shutdown() が login の決着を待つ上限 (ミリ秒)。
  loginGraceMs?: number;
};

export type Lifecycle = {
  start(): Promise<void>;
  shutdown(): Promise<void>;
};

// 起動と終了の順序だけを持つ。Discord と SSE の実体は引数で受ける。
// start() は 1 回だけ呼ぶ前提で、2 回呼んだ場合の扱いは決めていない (login が 2 回走り、最初の購読が残る)。
export function createLifecycle(options: LifecycleOptions): Lifecycle {
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | undefined;
  let loginPromise: Promise<void> | undefined;
  let loginPending = false;
  // 通常の login は数秒で終わる。docker stop は SIGTERM の 10 秒後に SIGKILL を送るので、
  // それより短くして destroy() の時間を残す。
  const loginGraceMs = options.loginGraceMs ?? 5_000;
  let subscription: { close(): Promise<void> } | undefined;

  const start = async () => {
    if (shuttingDown) {
      return;
    }
    loginPending = true;
    loginPromise = options.login().finally(() => {
      loginPending = false;
    });
    await loginPromise;
    // login の完了を待つ間に終了処理が始まった場合は、購読を始めない (始めると閉じられずに残る)。
    if (!shuttingDown) {
      subscription = options.subscribe();
    }
  };

  const shutdown = () => {
    // 最初の 1 回だけ処理し、2 回目以降は同じ Promise を返す。
    shutdownPromise ??= (async () => {
      shuttingDown = true;
      // login の途中で destroy() を呼ぶと、区間によって、login がそのまま進んで接続が残るか、
      // login が解決しないまま終わるかのどちらかになる。決着 (resolve でも reject でも) を待ってから破棄する。
      // reject は start() の側で呼び出し側に伝わるので、ここでは握る。
      // ただし login は gateway に繋がらないと決着しないことがあり、無期限に待つと終了できない。
      // そのため待つ時間に上限を置く。上限を過ぎた後の destroy() は、待たない場合と同じく汚い終わり方になりうる。
      if (loginPromise && loginPending) {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), loginGraceMs);
        });
        const timedOut = await Promise.race([
          loginPromise.then(
            () => false,
            () => false,
          ),
          timeout,
        ]);
        clearTimeout(timer);
        if (timedOut) {
          options.logger.warn("login が決着しないまま終了処理を進める。");
        }
      }
      // 購読を閉じて新しいイベントを止め、送信待ちを流し切ってから client を破棄する。
      // 先に破棄すると、送信待ちの投稿が破棄済みの client で失敗する。
      // close や drain が失敗しても、後続の drain と破棄は必ず行い、最初の例外を最後に投げる (2 件目以降はログに出す)。
      // 購読がまだ無い場合 (login の前後) は close を飛ばす。
      let firstError: { error: unknown } | undefined;
      const attempt = async (
        step: (() => Promise<void> | undefined) | undefined,
      ) => {
        try {
          await step?.();
        } catch (error) {
          if (firstError === undefined) {
            firstError = { error };
          } else {
            // 最初の例外だけを投げるので、2 件目以降はここで残す。
            options.logger.error("終了処理の後続の手順が失敗した。", {
              err: error,
            });
          }
        }
      };
      await attempt(() => subscription?.close());
      await attempt(() => options.drain?.());
      await attempt(() => options.destroy());
      if (firstError !== undefined) {
        throw firstError.error;
      }
    })();
    return shutdownPromise;
  };

  return { start, shutdown };
}
