import { createInputBridge } from "./bridge/input.ts";
import { createApi } from "./server/api.ts";
import { createBot, loginAndWaitReady } from "./discord/bot.ts";
import { createPoster, discordChannels } from "./discord/post.ts";
import { type Config, loadConfig } from "./config.ts";
import { subscribeEvents } from "./server/events.ts";
import {
  createInteractionEntry,
  interactionTypeName,
} from "./discord/interactions.ts";
import { createMessageEntry } from "./discord/messages.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createLogger } from "./logger.ts";
import { loadSettings } from "./settings/load.ts";
import { usesTriggerAll } from "./settings/resolve.ts";

async function run(config: Config) {
  const logger = createLogger({ level: config.logLevel });

  let settings: Awaited<ReturnType<typeof loadSettings>>;
  try {
    settings = await loadSettings(config.configDir, config.idPrefix);
  } catch (error) {
    logger.error("設定ディレクトリの読み込みに失敗した。", { err: error });
    process.exitCode = 1;
    return;
  }
  for (const warning of settings.warnings) {
    logger.warn("設定の読み込みで警告が出た。", { detail: warning });
  }
  logger.info("設定を読み込んだ。", {
    channels: settings.conversations.channels.size,
    threads: settings.conversations.threads.size,
    schedulers: settings.schedulers.definitions.size,
  });

  const api = createApi(config.serverUrl);
  // path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
  const eventsUrl = api.events.$url();
  logger.info("イベントの購読先を決めた。", {
    url: `${eventsUrl.origin}${eventsUrl.pathname}`,
  });
  // 個別の処理はまだ無い。#17・#18 がここを差し替える。
  const onInteraction = createInteractionEntry({
    allowed: { guildId: config.guildId, userId: config.userId },
    logger,
    handle: async (interaction) => {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        interactionType: interactionTypeName(interaction.type),
      });
    },
  });
  const onMessage = createMessageEntry({
    allowed: { guildId: config.guildId, userId: config.userId },
    logger,
    handle: createInputBridge({
      api,
      idPrefix: config.idPrefix,
      conversations: settings.conversations,
      logger,
    }),
  });
  const client = createBot(logger, {
    onInteraction,
    onMessage,
    messageContent: usesTriggerAll(settings.conversations),
  });
  const poster = createPoster({
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    resolveChannel: discordChannels(client),
    logger,
  });

  const lifecycle = createLifecycle({
    // token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
    login: () => loginAndWaitReady(client, config.discordToken),
    subscribe: () =>
      subscribeEvents({
        url: eventsUrl.toString(),
        logger,
        handler: {
          onOpen: () => {
            logger.info("イベントを購読した。");
          },
          onEvent: (event) => {
            logger.debug("イベントを受け取った。", { eventType: event.type });
            poster.onEvent(event);
          },
        },
      }),
    drain: () => poster.drain(),
    destroy: () => client.destroy(),
    logger,
  });

  // どちらのシグナルでも接続を閉じて終了する。二重に走らないことと、login の決着を待つことは lifecycle が持つ。
  // process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。
  // 終了処理の失敗は handler の中で受け、未処理の rejection でプロセスを落とさない。
  const onSignal = () => {
    lifecycle.shutdown().catch((error: unknown) => {
      logger.error("終了処理に失敗した。", { err: error });
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    await lifecycle.start();
  } catch (error) {
    logger.error("Discord へのログインに失敗した。", { err: error });
    process.exitCode = 1;
  }
}

let config: Config | undefined;
try {
  config = loadConfig(process.env);
} catch (error) {
  // 水準が決まる前なので、下限は info に固定する。
  createLogger({ level: "info" }).error("設定の読み込みに失敗した。", {
    err: error,
  });
  process.exitCode = 1;
}

if (config !== undefined) {
  await run(config);
}
