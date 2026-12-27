import { generateDependencyReport } from "@discordjs/voice";
import { createBridges } from "./bridgeWiring.ts";
import { type Config, loadConfig } from "./config.ts";
import { createBot, loginAndWaitReady } from "./discord/bot.ts";
import { createBotHandlers, setUpOnReady } from "./discord/handlers.ts";
import { createDiscordOutput, startOrphanSweep } from "./discord/output.ts";
import { createSpeakers } from "./discord/speakers.ts";
import { createEventsHandler } from "./eventsHandler.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createLogger } from "./logging/logging.ts";
import { createAnswerApi } from "./server/answers.ts";
import { createApi } from "./server/api.ts";
import { subscribeEvents } from "./server/events.ts";
import { createSchedulerApi } from "./server/schedulers.ts";
import { createEventState } from "./server/state.ts";
import { loadSettings } from "./settings/load.ts";
import type { Settings } from "./settings/load.ts";
import { watchConfig } from "./settings/watch.ts";
import {
  createSettingsStore,
  createSettingsSync,
  logSettings,
} from "./settingsSync.ts";
import { handleSignals } from "./signals.ts";
import { createSlash } from "./slashWiring.ts";
import { createVoiceWiring } from "./voiceWiring.ts";

// 設定ディレクトリの変更を読み直すまでに待つ時間。連続した書き込みを 1 回にまとめる。
const WATCH_DEBOUNCE_MS = 500;

async function run(config: Config) {
  const logger = createLogger({
    out: process.stdout,
    level: config.logLevel,
  });

  let initialSettings: Settings;
  try {
    initialSettings = await loadSettings(config.configDir, config.idPrefix);
  } catch (error) {
    logger.error("設定ディレクトリの読み込みに失敗した。", { err: error });
    process.exitCode = 1;
    return;
  }
  for (const warning of initialSettings.warnings) {
    logger.warn("設定の読み込みで警告が出た。", {
      "todaimori.warning.message": warning,
    });
  }
  logger.info("音声の依存を調べた。", {
    "todaimori.voice.dependency_report": generateDependencyReport(),
  });
  logSettings(logger, "設定を読み込んだ。", initialSettings);

  const api = createApi(config.serverUrl);
  // path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
  const eventsUrl = api.events.$url();
  logger.info("イベントの購読先を決めた。", {
    "url.full": `${eventsUrl.origin}${eventsUrl.pathname}`,
  });
  const store = createSettingsStore(initialSettings);
  const schedulerApi = createSchedulerApi(api, { logger });
  const settingsSync = createSettingsSync({
    config,
    logger,
    schedulerApi,
    store,
    // voiceWiring は後で作るので遅延参照する。
    syncVoice: () => voiceWiring.syncVoice(),
  });
  // 起動時に 1 回揃える。購読は login の後に始まるので、login が失敗または停滞しても揃うようにする。
  settingsSync.syncToServer();

  // handler の組み立てに client が要るので、遅延参照する。
  const client = createBot(logger, {
    onInteraction: (interaction) => handlers.onInteraction(interaction),
    onMessage: (message) => handlers.onMessage(message),
    onVoiceStateUpdate: (oldState, newState) =>
      handlers.onVoiceStateUpdate(oldState, newState),
    messageContent: store.messageContent,
  });
  const speakers = createSpeakers();
  const output = createDiscordOutput({
    client,
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    logger,
    answers: createAnswerApi(api),
    speakers,
  });
  const { poster, typing, approvals, questions } = output;
  const bridges = createBridges({
    config,
    logger,
    api,
    store,
    speakers,
    output,
  });
  const voiceWiring = createVoiceWiring({
    config,
    logger,
    client,
    store,
    poster,
    bridge: bridges.input,
  });
  const { voice, speaker } = voiceWiring;
  const state = createEventState();
  const handlers = createBotHandlers({
    allowed: { guildId: config.guildId, userIds: config.userIds },
    logger,
    client,
    slash: createSlash({
      config,
      logger,
      store,
      state,
      schedulerApi,
      bridges,
      voice,
      // lifecycle は後で作る。shutdown は function 宣言なので参照できる。
      restart: () => {
        logger.info("slash command で再起動する。");
        process.exitCode = 1;
        shutdown();
      },
    }),
    pending: output,
    send: bridges.input.send,
    voiceFollow: voiceWiring.voiceFollow,
  });
  setUpOnReady(client, config.guildId, logger, voiceWiring.syncVoice);
  const orphanTimer = startOrphanSweep(approvals, questions);

  const watchAbort = new AbortController();

  const lifecycle = createLifecycle({
    // token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
    login: () => loginAndWaitReady(client, config.discordToken),
    subscribe: () =>
      subscribeEvents({
        url: eventsUrl.toString(),
        logger,
        handler: createEventsHandler({
          logger,
          idPrefix: config.idPrefix,
          store,
          state,
          speakers,
          bridges,
          voice: voiceWiring,
          output,
          syncToServer: settingsSync.syncToServer,
        }),
      }),
    drain: () => {
      clearInterval(orphanTimer);
      watchAbort.abort();
      typing.stopAll();
      speaker?.stop();
      // poster.drain() は待ち行列を閉じるので、待ちの投稿の書き換えは閉じる前に積む。
      approvals.stop();
      questions.stop();
      return Promise.all([poster.drain(), voice.destroy()]).then(() => {});
    },
    destroy: () => client.destroy(),
    logger,
  });

  // シグナルでも slash command の再起動でも、接続を閉じて終了する。二重に走らないことと、login の決着を待つことは lifecycle が持つ。
  // process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。例外は終了処理の途中でシグナルを受け直した場合 (signals.ts)。
  // 終了処理の失敗は中で受け、未処理の rejection でプロセスを落とさない。
  // function 宣言なので、上の slash の restart からも参照できる。
  function shutdown() {
    lifecycle.shutdown().catch((error: unknown) => {
      logger.error("終了処理に失敗した。", { err: error });
      process.exitCode = 1;
    });
  }
  handleSignals({ shutdown, logger });

  // 監視は abort (drain) で止まるまで続く。止まったら設定が反映されなくなるので、終了する。
  void watchConfig({
    dir: config.configDir,
    signal: watchAbort.signal,
    debounceMs: WATCH_DEBOUNCE_MS,
    onChange: settingsSync.runReload,
    logger,
  }).then((stopped) => {
    if (stopped === undefined) {
      return;
    }
    logger.error("設定の監視が止まった。", { err: stopped.err });
    process.exitCode = 1;
    shutdown();
  });

  try {
    await lifecycle.start();
  } catch (error) {
    logger.error("Discord へのログインに失敗した。", { err: error });
    process.exitCode = 1;
    // 先に始めたファイル監視がイベントループを保つので、止めないとプロセスが終わらない。
    shutdown();
  }
}

let config: Config | undefined;
try {
  config = loadConfig(process.env);
} catch (error) {
  // ログレベルが決まる前なので、下限は INFO に固定する。
  createLogger({ out: process.stdout, level: "INFO" }).error(
    "設定の読み込みに失敗した。",
    {
      err: error,
    },
  );
  process.exitCode = 1;
}

if (config !== undefined) {
  await run(config);
}
