import { createInputBridge } from "./bridge/input.ts";
import { createSchedulerBridge } from "./bridge/scheduler.ts";
import { createSender } from "./bridge/send.ts";
import { createApi } from "./server/api.ts";
import { createBot, loginAndWaitReady, onceReady } from "./discord/bot.ts";
import { createApprovals } from "./discord/approvals.ts";
import { parseCustomId } from "./discord/customId.ts";
import { formatNotice } from "./discord/notice.ts";
import type { Notice } from "./discord/notice.ts";
import { createPendingTable } from "./discord/pending.ts";
import { discordPlaces } from "./discord/place.ts";
import { discordTemplateVars } from "./discord/template-vars.ts";
import { createPoster, discordChannels } from "./discord/post.ts";
import { createSerialQueue } from "./discord/queue.ts";
import { createSpeakers } from "./discord/speakers.ts";
import { routeConversation } from "./discord/route.ts";
import { splitOutput } from "./discord/split.ts";
import { createQuestions } from "./discord/questions.ts";
import { createTyping } from "./discord/typing.ts";
import { type Config, loadConfig } from "./config.ts";
import { subscribeEvents } from "./server/events.ts";
import { createInteractionEntry } from "./discord/interactions.ts";
import { todaimori } from "./discord/commands/index.ts";
import { registerCommands } from "./discord/slash.ts";
import { createMessageEntry } from "./discord/messages.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createLogger } from "./logger.ts";
import { createReloader } from "./reload.ts";
import { writeReloadStatus } from "./reload-status.ts";
import { createAnswerApi } from "./server/answers.ts";
import {
  createSchedulerApi,
  listAllSchedulers,
  syncSchedulers,
} from "./server/schedulers.ts";
import { createEventState } from "./server/state.ts";
import { loadSettings } from "./settings/load.ts";
import { watchConfig } from "./settings/watch.ts";
import type { Settings } from "./settings/load.ts";
import { usesTriggerAll } from "./settings/resolve.ts";
import { conversationStatus } from "./status.ts";

// 設定ディレクトリの変更を読み直すまでに待つ時間。連続した書き込みを 1 回にまとめる。
const WATCH_DEBOUNCE_MS = 500;
// 期限を過ぎた承認・質問の投稿を見回る間隔。
const ORPHAN_SWEEP_MS = 30_000;

async function run(config: Config) {
  const logger = createLogger({ level: config.logLevel });

  let settings: Settings;
  try {
    settings = await loadSettings(config.configDir, config.idPrefix);
  } catch (error) {
    logger.error("設定ディレクトリの読み込みに失敗した。", { err: error });
    process.exitCode = 1;
    return;
  }
  for (const warning of settings.warnings) {
    logger.warn("設定の読み込みで警告が出た。", {
      "todaimori.warning.message": warning,
    });
  }
  logger.info("設定を読み込んだ。", {
    "todaimori.settings.channel_count": settings.conversations.channels.size,
    "todaimori.settings.thread_count": settings.conversations.threads.size,
    "todaimori.settings.scheduler_count": settings.schedulers.definitions.size,
  });

  const api = createApi(config.serverUrl);
  // path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
  const eventsUrl = api.events.$url();
  logger.info("イベントの購読先を決めた。", {
    "url.full": `${eventsUrl.origin}${eventsUrl.pathname}`,
  });
  // 本文を受け取る intent は Client を作る時点で決まる。ファイル監視の読み直しでは付け直せない。
  const messageContent = usesTriggerAll(settings.conversations);
  const schedulerApi = createSchedulerApi(api, { logger });
  const reloader = createReloader({
    load: () => loadSettings(config.configDir, config.idPrefix),
    apply: (next) => {
      settings = next;
      if (usesTriggerAll(next.conversations) && !messageContent) {
        const notice =
          "trigger: all の設定が入ったが、発言の本文を受け取る設定は起動時に決まる。反映には再起動が要る。";
        logger.warn(notice);
        return [notice];
      }
      return [];
    },
    current: () => settings,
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
  // 起動時に 1 回揃える。購読は login の後に始まるので、login が失敗または停滞しても揃うようにする。
  syncToServer();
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
        logger.info("設定を読み直した。", {
          "todaimori.settings.channel_count":
            outcome.settings.conversations.channels.size,
          "todaimori.settings.thread_count":
            outcome.settings.conversations.threads.size,
          "todaimori.settings.scheduler_count":
            outcome.settings.schedulers.definitions.size,
        });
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
  // 発言と定期実行の送信は、同じ会話への入力が並行に走らないよう 1 本の待ち行列に通す。
  const sender = createSender({ api, logger });
  // 定期実行の一時的な会話と command の投稿先。ephemeral と command で channel を持つ定義だけが答える。
  // settings は読み直しで差し替わるので、呼ばれた時点の値を読む。
  const schedulerChannel = (name: string): string | undefined => {
    const definition = settings.schedulers.definitions.get(name);
    return definition?.mode === "ephemeral" || definition?.mode === "command"
      ? definition.channel
      : undefined;
  };
  // 失敗の通知。その会話の channel へ、poster の直列キューに載せて投稿する。poster は後で作るので遅延参照する。
  // 投稿先が channel でない会話 (foreign・scheduler・invalid) には通知しない。投稿の失敗は poster がログに残す。
  const notifyFailure = (conversationId: string, notice: Notice): void => {
    const route = routeConversation(
      config.idPrefix,
      conversationId,
      schedulerChannel,
    );
    if (route.kind !== "channel") {
      return;
    }
    void poster.run(
      conversationId,
      route.channelId,
      (channel) => channel.send(formatNotice(notice)),
      "失敗の通知の投稿に失敗した。",
    );
  };
  // command の stdout の投稿。poster の直列キューに載せて、先頭の数件だけを順に投稿する。
  const postCommandOutput = (
    conversationId: string,
    output: { text: string; truncated: boolean },
  ): void => {
    const route = routeConversation(
      config.idPrefix,
      conversationId,
      schedulerChannel,
    );
    if (route.kind !== "channel") {
      return;
    }
    void poster.run(
      conversationId,
      route.channelId,
      async (channel) => {
        for (const piece of splitOutput(output.text, {
          truncated: output.truncated,
        })) {
          await channel.send(piece);
        }
      },
      "コマンドの出力の投稿に失敗した。",
    );
  };
  const speakers = createSpeakers();
  const bridge = createInputBridge({
    api,
    idPrefix: config.idPrefix,
    conversations: () => settings.conversations,
    logger,
    sender,
    speakers,
    notify: (id, notice) => notifyFailure(id, notice),
    // client は後で作るので遅延参照する。
    templateVars: (place) => templateVars.forPlace(place),
  });
  // slash command の処理。
  const slash = todaimori.handler({
    logger,
    idPrefix: config.idPrefix,
    stopConversation: (id) => bridge.stop(id),
    resetConversation: (place) => bridge.reset(place),
    conversationStatus: (place) =>
      conversationStatus(
        {
          idPrefix: config.idPrefix,
          configDir: config.configDir,
          conversations: settings.conversations,
          state,
          restartRequired:
            usesTriggerAll(settings.conversations) && !messageContent,
        },
        place,
      ),
    listSchedulers: () => listAllSchedulers(schedulerApi),
    triggerScheduler: async (id) => (await schedulerApi.trigger(id)).status,
  });
  // 部品と modal の submit は custom_id の種別で承認か質問の処理へ、それ以外は slash command へ渡す。
  // approvals と questions は poster と client の後に作るので、遅延参照する。
  const onInteraction = createInteractionEntry({
    allowed: { guildId: config.guildId, userIds: config.userIds },
    logger,
    handle: (interaction) => {
      if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
        // 解釈できない custom_id は承認の処理が warn を出して捨てる。
        return parseCustomId(interaction.customId)?.kind === "qs"
          ? questions.handle(interaction)
          : approvals.handle(interaction);
      }
      return slash(interaction);
    },
  });
  const onMessage = createMessageEntry({
    allowed: { guildId: config.guildId, userIds: config.userIds },
    logger,
    handle: bridge.send,
  });
  const client = createBot(logger, {
    onInteraction,
    onMessage,
    messageContent,
  });
  const templateVars = discordTemplateVars(
    client,
    { guildId: config.guildId },
    logger,
  );
  // 登録の失敗では起動を止めない。command が古いまま動くだけで、再起動すれば直せる。
  onceReady(client, (readyClient) => {
    registerCommands(readyClient, config.guildId, [todaimori.definition]).then(
      () => {
        logger.info("slash command を登録した。");
      },
      (error: unknown) => {
        logger.error("slash command の登録に失敗した。", { err: error });
      },
    );
  });
  const poster = createPoster({
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    resolveChannel: discordChannels(client),
    logger,
    schedulerChannel,
    speaker: (correlationId) => speakers.take(correlationId),
  });
  const typing = createTyping({
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    resolveChannel: discordChannels(client),
    logger,
    schedulerChannel,
  });
  const pendingTable = createPendingTable();
  const answerApi = createAnswerApi(api);
  const approvals = createApprovals({
    idPrefix: config.idPrefix,
    poster,
    table: pendingTable,
    answers: answerApi,
    logger,
    schedulerChannel,
  });
  const questions = createQuestions({
    idPrefix: config.idPrefix,
    poster,
    table: pendingTable,
    answers: answerApi,
    logger,
    schedulerChannel,
  });
  // 期限を過ぎても終了のイベントが届かない投稿を閉じる見回り。server の再起動と、SSE の切断中の解決がこれに当たる。
  const orphanTimer = setInterval(() => {
    const now = Temporal.Now.instant();
    approvals.expire(now);
    questions.expire(now);
  }, ORPHAN_SWEEP_MS);
  orphanTimer.unref();
  const state = createEventState();
  const schedulerBridge = createSchedulerBridge({
    api,
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    schedulers: () => settings.schedulers,
    conversations: () => settings.conversations,
    sender,
    lookupPlace: discordPlaces(client),
    queue: createSerialQueue(),
    notify: (id, notice) => notifyFailure(id, notice),
    isSchedulerConversation: (id) => id.startsWith(`${config.idPrefix}:sched:`),
    logger,
    templateVars,
    commandCwd: config.configDir,
    postText: postCommandOutput,
  });

  const watchAbort = new AbortController();

  const lifecycle = createLifecycle({
    // token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
    login: () => loginAndWaitReady(client, config.discordToken),
    subscribe: () =>
      subscribeEvents({
        url: eventsUrl.toString(),
        logger,
        handler: {
          onOpen: () => {
            // 待っている状態は接続ごとに捨てる。server が接続の直後に流し直す。
            state.reset();
            // 再接続のたびにも、手元の設定を server と揃え直す (起動時の 1 回とは別)。
            syncToServer();
            logger.info("イベントを購読した。");
          },
          onClose: () => typing.stopAll(),
          onEvent: (event) => {
            logger.debug("イベントを受け取った。", {
              "todaimori.event.type": event.type,
            });
            let duplicate = false;
            try {
              ({ duplicate } = state.apply(event));
              if (duplicate) {
                // input と答えは載せない。種別と ID だけを出す。
                logger.debug("再現のイベントを重複として扱った。", {
                  "todaimori.event.type": event.type,
                  "todaimori.approval.id":
                    event.type === "approval.requested"
                      ? event.approval.id
                      : undefined,
                  "todaimori.question.id":
                    event.type === "question.requested"
                      ? event.question.id
                      : undefined,
                });
              }
            } catch (error) {
              // 状態の更新の失敗で投稿を止めない。
              logger.error("イベントを状態へ反映できなかった。", {
                err: error,
                "todaimori.event.type": event.type,
              });
            }
            try {
              typing.onEvent(event);
            } catch (error) {
              // 入力中の表示の失敗で投稿を止めない。
              logger.error("イベントを入力中の表示へ反映できなかった。", {
                err: error,
                "todaimori.event.type": event.type,
              });
            }
            // 状態に idle を当ててから bridge に渡す。
            schedulerBridge.onEvent(event);
            poster.onEvent(event);
            speakers.onEvent(event);
            approvals.onEvent(event, { duplicate });
            questions.onEvent(event, { duplicate });
          },
        },
      }),
    drain: () => {
      clearInterval(orphanTimer);
      watchAbort.abort();
      typing.stopAll();
      // poster.drain() は待ち行列を閉じるので、待ちの投稿の書き換えは閉じる前に積む。
      approvals.stop();
      questions.stop();
      // 実行中の command は detached で、終了のシグナルが届かない。poster.drain() の前に止める。
      schedulerBridge.stopCommands();
      return poster.drain();
    },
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

  // 監視は abort (drain) で止まるまで続く。止まったら設定が反映されなくなるので、終了する。
  void watchConfig({
    dir: config.configDir,
    signal: watchAbort.signal,
    debounceMs: WATCH_DEBOUNCE_MS,
    onChange: runReload,
    logger,
  }).then((stopped) => {
    if (stopped === undefined) {
      return;
    }
    logger.error("設定の監視が止まった。", { err: stopped.err });
    process.exitCode = 1;
    lifecycle.shutdown().catch((error: unknown) => {
      logger.error("終了処理に失敗した。", { err: error });
      process.exitCode = 1;
    });
  });

  try {
    await lifecycle.start();
  } catch (error) {
    logger.error("Discord へのログインに失敗した。", { err: error });
    process.exitCode = 1;
    // 先に始めたファイル監視がイベントループを保つので、止めないとプロセスが終わらない。
    lifecycle.shutdown().catch((shutdownError: unknown) => {
      logger.error("終了処理に失敗した。", { err: shutdownError });
      process.exitCode = 1;
    });
  }
}

let config: Config | undefined;
try {
  config = loadConfig(process.env);
} catch (error) {
  // 水準が決まる前なので、下限は INFO に固定する。
  createLogger({ level: "INFO" }).error("設定の読み込みに失敗した。", {
    err: error,
  });
  process.exitCode = 1;
}

if (config !== undefined) {
  await run(config);
}
