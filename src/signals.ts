// SIGINT・SIGTERM を受けて終了処理を呼ぶ。
import type { Logger } from "./logging/logging.ts";

// 最初のシグナルからこの時間以内に届いたシグナルは無視する。
// bun run 経由で起動すると、端末の Ctrl-C 1 回で同じ SIGINT が 2 回届く (端末からの分と bun run が転送する分) ため。
const REPEAT_IGNORE_MS = 1000;

// 即終了の終了コード。128 + シグナル番号。
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

export function handleSignals(options: {
  shutdown: () => void;
  logger: Logger;
  emitter?: { on(signal: keyof typeof EXIT_CODES, listener: () => void): void };
  // 経過時間の測定に使う時刻 (ミリ秒)。
  now?: () => number;
  exit?: (code: number) => void;
}): void {
  const {
    shutdown,
    logger,
    emitter = process,
    now = () => performance.now(),
    exit = (code) => process.exit(code),
  } = options;
  let firstAt: number | undefined;
  const handle = (signal: keyof typeof EXIT_CODES) => {
    if (firstAt === undefined) {
      firstAt = now();
      shutdown();
      return;
    }
    if (now() - firstAt <= REPEAT_IGNORE_MS) {
      return;
    }
    // 終了処理には全体の時間の上限が無いので、固まったときにもう一度送れば抜けられるようにする。
    logger.warn("終了処理の途中でシグナルを受けたので、すぐに終了する。");
    exit(EXIT_CODES[signal]);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    emitter.on(signal, () => handle(signal));
  }
}
