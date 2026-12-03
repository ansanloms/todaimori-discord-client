import { watch as fsWatch } from "node:fs/promises";
import { sep } from "node:path";
import type { Logger } from "../logger.ts";

type WatchEvent = { eventType: string; filename: string | null };
type WatchFn = (
  dir: string,
  options: { recursive: true; signal: AbortSignal },
) => AsyncIterable<WatchEvent>;

export type WatchConfigOptions = {
  dir: string;
  signal: AbortSignal;
  debounceMs: number;
  onChange: () => void | Promise<void>;
  logger: Logger;
  // テスト用に差し替える。
  watch?: WatchFn;
};

export type WatchStopped = { stopped: true; err?: unknown };

// dir 以下の変更を監視し、debounce して onChange を呼ぶ。
// signal で止めたときは正常に解決する。それ以外で反復が終わったときは { stopped: true } を返す。
// パスのどの区間でも . で始まるもの (dotfile と dot ディレクトリ配下。.git 等) の変化は無視する。
// ローダが読まない対象で、.reload-status.json の自己ループも断てる。
// overflow は既定のまま。あふれた分は後に残ったイベントの debounce に吸収され、読み直しは取りこぼさない。
function isHidden(filename: string): boolean {
  return filename
    .split(sep === "/" ? "/" : /[\\/]/)
    .some((segment) => segment.startsWith("."));
}

export async function watchConfig(
  options: WatchConfigOptions,
): Promise<WatchStopped | undefined> {
  const { dir, signal, debounceMs, onChange, logger } = options;
  const watch = options.watch ?? (fsWatch as WatchFn);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const fire = () => {
    timer = undefined;
    // onChange は同期でも非同期でもよい。どちらの例外も握って監視を続ける。
    Promise.resolve()
      .then(onChange)
      .catch((error: unknown) => {
        logger.error("設定の変更の処理に失敗した。", { err: error });
      });
  };

  try {
    for await (const event of watch(dir, { recursive: true, signal })) {
      if (event.filename !== null && isHidden(event.filename)) {
        continue;
      }
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      timer = setTimeout(fire, debounceMs);
    }
  } catch (error) {
    if (signal.aborted) {
      return undefined;
    }
    return { stopped: true, err: error };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }
  return signal.aborted ? undefined : { stopped: true };
}
