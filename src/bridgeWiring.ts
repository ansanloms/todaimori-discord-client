// 入力・定期実行・task の bridge の組み立て。
import { createInputBridge } from "./bridge/input.ts";
import { createSchedulerBridge } from "./bridge/scheduler.ts";
import { createSender } from "./bridge/send.ts";
import { createTaskBridge } from "./bridge/task.ts";
import type { Config } from "./config.ts";
import type { DiscordOutput } from "./discord/output.ts";
import { createSerialQueue } from "./discord/queue.ts";
import type { Speakers } from "./discord/speakers.ts";
import type { Logger } from "./logging/logging.ts";
import type { Api } from "./server/api.ts";
import type { SettingsStore } from "./settingsSync.ts";

export function createBridges(options: {
  config: Pick<Config, "idPrefix" | "guildId">;
  logger: Logger;
  api: Api;
  store: SettingsStore;
  speakers: Speakers;
  output: DiscordOutput;
}) {
  const { config, logger, api, store, speakers, output } = options;
  const { templateVars, lookupPlace, notifyFailure } = output;
  // 発言と定期実行の送信は、同じ会話への入力が並行に走らないよう 1 本の待ち行列に通す。
  const sender = createSender({ api, logger });
  const input = createInputBridge({
    api,
    idPrefix: config.idPrefix,
    conversations: () => store.current().conversations,
    logger,
    sender,
    speakers,
    notify: notifyFailure,
    templateVars: (place) => templateVars.forPlace(place),
  });
  const scheduler = createSchedulerBridge({
    api,
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    schedulers: () => store.current().schedulers,
    conversations: () => store.current().conversations,
    sender,
    lookupPlace,
    queue: createSerialQueue(),
    notify: notifyFailure,
    logger,
    templateVars,
    speakers,
  });
  const task = createTaskBridge({
    api,
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    tasks: () => store.current().tasks,
    sender,
    lookupPlace,
    queue: createSerialQueue(),
    logger,
    templateVars,
  });
  return { input, scheduler, task };
}

export type Bridges = ReturnType<typeof createBridges>;
