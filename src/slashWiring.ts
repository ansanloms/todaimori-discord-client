// slash command の処理の組み立て。
import type { Bridges } from "./bridgeWiring.ts";
import type { Config } from "./config.ts";
import { todaimori } from "./discord/commands/index.ts";
import type { Logger } from "./logging/logging.ts";
import { listAllSchedulers, type SchedulerApi } from "./server/schedulers.ts";
import type { EventState } from "./server/state.ts";
import { definitionSummaries } from "./settings/load.ts";
import type { SettingsStore } from "./settingsSync.ts";
import { conversationStatus } from "./status.ts";
import type { VoiceWiring } from "./voiceWiring.ts";

export function createSlash(options: {
  config: Pick<Config, "idPrefix" | "configDir">;
  logger: Logger;
  store: SettingsStore;
  state: EventState;
  schedulerApi: SchedulerApi;
  bridges: Bridges;
  voice: VoiceWiring["voice"];
  restart: () => void;
}) {
  const {
    config,
    logger,
    store,
    state,
    schedulerApi,
    bridges,
    voice,
    restart,
  } = options;
  return todaimori.handler({
    logger,
    idPrefix: config.idPrefix,
    stopConversation: (id) => bridges.input.stop(id),
    resetConversation: (place) => bridges.input.reset(place),
    conversationStatus: (place) => {
      const { conversations } = store.current();
      return conversationStatus(
        {
          idPrefix: config.idPrefix,
          configDir: config.configDir,
          conversations,
          state,
          restartRequired: store.needsRestart(conversations),
        },
        place,
      );
    },
    listSchedulers: () => listAllSchedulers(schedulerApi),
    triggerScheduler: async (id) => (await schedulerApi.trigger(id)).status,
    runTask: (name, place) => bridges.task.run(name, place),
    listTasks: () => bridges.task.list(),
    // 再読み込みで settings が差し替わるので、呼ぶたびに読む。
    listLocalSchedulers: () =>
      definitionSummaries(store.current().schedulers.definitions),
    joinVoice: (userId) => voice.join(userId),
    leaveVoice: () => voice.leave(),
    // 応答の送信を試みた後 (送信に失敗した場合も含む) にだけ呼ばれる。
    restart,
  });
}
