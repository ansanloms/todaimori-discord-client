// 読み込んだ設定の保持と、読み直し・server との同期。
import type { Config } from "./config.ts";
import type { Logger } from "./logging/logging.ts";
import { createReloader } from "./reload.ts";
import { writeReloadStatus } from "./reload-status.ts";
import { type SchedulerApi, syncSchedulers } from "./server/schedulers.ts";
import { loadSettings } from "./settings/load.ts";
import type { Settings } from "./settings/load.ts";
import { usesTriggerAll } from "./settings/resolve.ts";

export type SettingsStore = {
  current: () => Settings;
  replace: (next: Settings) => void;
  // 本文を受け取る intent は Client を作る時点で決まる。ファイル監視の読み直しでは付け直せない。
  messageContent: boolean;
  // trigger: all の設定があるのに、起動時に本文を受け取る設定になっていない。反映には再起動が要る。
  needsRestart: (conversations: Settings["conversations"]) => boolean;
};

export function createSettingsStore(initial: Settings): SettingsStore {
  let settings = initial;
  const messageContent = usesTriggerAll(initial.conversations);
  return {
    current: () => settings,
    replace: (next) => {
      settings = next;
    },
    messageContent,
    needsRestart: (conversations) =>
      usesTriggerAll(conversations) && !messageContent,
  };
}

// 読み込んだ設定の件数をログに出す。起動時と読み直しで文言だけが違う。
export function logSettings(
  logger: Logger,
  message: string,
  loaded: Settings,
): void {
  logger.info(message, {
    "todaimori.settings.channel_count": loaded.conversations.channels.size,
    "todaimori.settings.thread_count": loaded.conversations.threads.size,
    "todaimori.settings.scheduler_count": loaded.schedulers.definitions.size,
    "todaimori.settings.task_count": loaded.tasks.definitions.size,
  });
}

export function createSettingsSync(options: {
  config: Pick<Config, "configDir" | "idPrefix">;
  logger: Logger;
  schedulerApi: SchedulerApi;
  store: SettingsStore;
  syncVoice: () => void;
}) {
  const { config, logger, schedulerApi, store, syncVoice } = options;
  const reloader = createReloader({
    load: () => loadSettings(config.configDir, config.idPrefix),
    apply: (next) => {
      store.replace(next);
      // VC ごとの autoJoin が変わりうるので、再読込のたびに揃える。sync は状況が同じなら何もしない。
      syncVoice();
      if (store.needsRestart(next.conversations)) {
        const notice =
          "trigger: all の設定が入ったが、発言の本文を受け取る設定は起動時に決まる。反映には再起動が要る。";
        logger.warn(notice);
        return [notice];
      }
      return [];
    },
    current: store.current,
    sync: (target) =>
      syncSchedulers({
        api: schedulerApi,
        idPrefix: config.idPrefix,
        definitions: target.schedulers.definitions,
      }),
  });
  const logSync = (
    label: string,
    result: { registered: number; removed: number; errors: string[] },
  ) => {
    logger.info(label, {
      "todaimori.scheduler.sync.registered_count": result.registered,
      "todaimori.scheduler.sync.removed_count": result.removed,
      "todaimori.scheduler.sync.error_count": result.errors.length,
    });
    for (const detail of result.errors) {
      logger.error("定期実行の同期でエラーが出た。", {
        "todaimori.error.message": detail,
      });
    }
  };
  // 手元の設定を server と揃える。待たず、失敗しても動き続ける。
  const syncToServer = () => {
    reloader.sync().then(
      (result) => logSync("定期実行を server と揃えた。", result),
      (error: unknown) => {
        logger.error("定期実行を server と揃えられなかった。", { err: error });
      },
    );
  };
  // 読み直し。設定ディレクトリの変更を監視して呼ぶ。種類ごとのログを出し、結果を status ファイルへ書く。
  const runReload = async () => {
    const outcome = await reloader.reload();
    switch (outcome.kind) {
      case "load-failed":
        logger.error("設定の読み直しに失敗した。", {
          "todaimori.error.message": outcome.message,
        });
        break;
      case "sync-failed":
        logger.error("定期実行を server と揃えられなかった。", {
          "todaimori.error.message": outcome.message,
        });
        break;
      case "done":
        for (const warning of outcome.settings.warnings) {
          logger.warn("設定の読み込みで警告が出た。", {
            "todaimori.warning.message": warning,
          });
        }
        logSettings(logger, "設定を読み直した。", outcome.settings);
        logSync("定期実行を server と揃えた。", outcome.sync);
        break;
    }
    await writeReloadStatus(
      config.configDir,
      outcome,
      Temporal.Now.instant(),
      logger,
    );
  };
  return { syncToServer, runReload };
}
