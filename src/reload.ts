import { messageOf } from "./error-message.ts";
import type { SyncResult } from "./server/schedulers.ts";
import type { Settings } from "./settings/load.ts";

// errors には定期実行と external の失敗が並ぶ。externalErrorCount はそのうち external の件数。
export type ReloadSyncResult = SyncResult & { externalErrorCount?: number };

export type ReloadOutcome =
  | { kind: "load-failed"; message: string }
  | {
      kind: "sync-failed";
      settings: Settings;
      notices: string[];
      message: string;
    }
  | {
      kind: "done";
      settings: Settings;
      notices: string[];
      sync: ReloadSyncResult;
    };

export type ReloaderDeps = {
  load: () => Promise<Settings>;
  // 読み直した設定に差し替え、利用者へ伝える注意の文を返す。無ければ空の配列。
  apply: (settings: Settings) => string[];
  // 今の設定。sync() が走る時点で引く。
  current: () => Settings;
  sync: (settings: Settings) => Promise<ReloadSyncResult>;
};

type Waiter<T> = {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

export function createReloader(deps: ReloaderDeps) {
  // PUT と DELETE が 2 系統で入り混じらないよう、reload と sync は 1 本の直列キューで走らせる。
  // 実行中に来た要求は種類ごとに 1 つの保留へまとめ、待っている全員がその追い実行の結果を受け取る。
  let running = false;
  let pendingReload: Waiter<ReloadOutcome>[] | undefined;
  let pendingSync: Waiter<ReloadSyncResult>[] | undefined;

  async function runReload(): Promise<ReloadOutcome> {
    let settings: Settings;
    try {
      settings = await deps.load();
    } catch (error) {
      return { kind: "load-failed", message: messageOf(error) };
    }
    const notices = deps.apply(settings);
    try {
      const sync = await deps.sync(settings);
      return { kind: "done", settings, notices, sync };
    } catch (error) {
      return {
        kind: "sync-failed",
        settings,
        notices,
        message: messageOf(error),
      };
    }
  }

  async function settle<T>(
    waiters: Waiter<T>[],
    job: () => Promise<T>,
  ): Promise<void> {
    try {
      const value = await job();
      for (const waiter of waiters) {
        waiter.resolve(value);
      }
    } catch (error) {
      for (const waiter of waiters) {
        waiter.reject(error);
      }
    }
  }

  async function pump(): Promise<void> {
    running = true;
    try {
      while (pendingReload !== undefined || pendingSync !== undefined) {
        if (pendingReload !== undefined) {
          const waiters = pendingReload;
          pendingReload = undefined;
          await settle(waiters, runReload);
        } else if (pendingSync !== undefined) {
          const waiters = pendingSync;
          pendingSync = undefined;
          await settle(waiters, () => deps.sync(deps.current()));
        }
      }
    } finally {
      running = false;
    }
  }

  return {
    reload(): Promise<ReloadOutcome> {
      return new Promise((resolve, reject) => {
        (pendingReload ??= []).push({ resolve, reject });
        if (!running) {
          void pump();
        }
      });
    },

    // 今の設定を server と揃える。reject したら呼び出し元へ伝えるが、キューは止めない。
    sync(): Promise<ReloadSyncResult> {
      return new Promise((resolve, reject) => {
        (pendingSync ??= []).push({ resolve, reject });
        if (!running) {
          void pump();
        }
      });
    },
  };
}
