import type { SyncResult } from "./server/schedulers.ts";
import type { Settings } from "./settings/load.ts";

export type ReloadOutcome =
  | { kind: "busy" }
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
      sync: SyncResult;
    };

export type ReloaderDeps = {
  load: () => Promise<Settings>;
  // 読み直した設定に差し替え、利用者へ伝える注意の文を返す。無ければ空の配列。
  apply: (settings: Settings) => string[];
  sync: (settings: Settings) => Promise<SyncResult>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createReloader(deps: ReloaderDeps) {
  // PUT と DELETE が 2 系統で入り混じらないよう、揃えている最中は次の実行を受けない。
  let running = false;

  return {
    async reload(): Promise<ReloadOutcome> {
      if (running) {
        return { kind: "busy" };
      }
      running = true;
      try {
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
      } finally {
        running = false;
      }
    },

    // 起動時の揃え。reload と同じ印を通す。揃えている最中なら何もしない。
    async sync(settings: Settings): Promise<SyncResult | undefined> {
      if (running) {
        return undefined;
      }
      running = true;
      try {
        return await deps.sync(settings);
      } finally {
        running = false;
      }
    },
  };
}
