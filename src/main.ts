import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  generateDependencyReport,
  joinVoiceChannel,
  StreamType,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import type { VoiceConnection } from "@discordjs/voice";
import { syncExternalConversations } from "./bridge/external.ts";
import { createInputBridge } from "./bridge/input.ts";
import { createSchedulerBridge } from "./bridge/scheduler.ts";
import { createTaskBridge } from "./bridge/task.ts";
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
import { createQuestions } from "./discord/questions.ts";
import { createTyping } from "./discord/typing.ts";
import { createVoice } from "./discord/voice.ts";
import type { VoiceStreamLike } from "./discord/voice.ts";
import { createListener } from "./voice/listen.ts";
import { decodeOpus } from "./voice/opus.ts";
import { createSpeaker } from "./voice/speak.ts";
import { createResponder, type SpokenDecision } from "./voice/respond.ts";
import { createStt } from "./voice/stt.ts";
import { createTts } from "./voice/tts.ts";
import { createVoiceFollow } from "./discord/voice-follow.ts";
import { type Config, loadConfig } from "./config.ts";
import { subscribeEvents } from "./server/events.ts";
import { createInteractionEntry } from "./discord/interactions.ts";
import { todaimori } from "./discord/commands/index.ts";
import { registerCommands } from "./discord/slash.ts";
import { authorize } from "./discord/authorize.ts";
import { createMessageEntry } from "./discord/messages.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createLogger } from "./logger.ts";
import { createReloader, type ReloadSyncResult } from "./reload.ts";
import { syncSettings } from "./sync.ts";
import { writeReloadStatus } from "./reload-status.ts";
import { createAnswerApi } from "./server/answers.ts";
import {
  createSchedulerApi,
  listAllSchedulers,
  syncSchedulers,
} from "./server/schedulers.ts";
import { createEventState } from "./server/state.ts";
import { definitionSummaries, loadSettings } from "./settings/load.ts";
import { watchConfig } from "./settings/watch.ts";
import type { Settings } from "./settings/load.ts";
import { resolveVoice, usesTriggerAll } from "./settings/resolve.ts";
import { isSchedulerConversationId } from "./settings/schedulerId.ts";
import { conversationStatus } from "./status.ts";

// 設定ディレクトリの変更を読み直すまでに待つ時間。連続した書き込みを 1 回にまとめる。
const WATCH_DEBOUNCE_MS = 500;
// 期限を過ぎた承認・質問の投稿を見回る間隔。
const ORPHAN_SWEEP_MS = 30_000;

async function run(config: Config) {
  const logger = createLogger({ level: config.logLevel });

  // 読み込んだ設定の件数をログに出す。起動時と読み直しで文言だけが違う。
  const logSettings = (message: string, loaded: Settings) => {
    logger.info(message, {
      "todaimori.settings.channel_count": loaded.conversations.channels.size,
      "todaimori.settings.thread_count": loaded.conversations.threads.size,
      "todaimori.settings.scheduler_count": loaded.schedulers.definitions.size,
      "todaimori.settings.task_count": loaded.tasks.definitions.size,
      "todaimori.settings.external_count": loaded.conversations.externals.size,
    });
  };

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
  logger.info("音声の依存を調べた。", {
    "todaimori.voice.dependency_report": generateDependencyReport(),
  });
  logSettings("設定を読み込んだ。", settings);

  const api = createApi(config.serverUrl);
  // path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
  const eventsUrl = api.events.$url();
  logger.info("イベントの購読先を決めた。", {
    "url.full": `${eventsUrl.origin}${eventsUrl.pathname}`,
  });
  // 本文を受け取る intent は Client を作る時点で決まる。ファイル監視の読み直しでは付け直せない。
  const messageContent = usesTriggerAll(settings.conversations);
  // trigger: all の設定があるのに、起動時に本文を受け取る設定になっていない。反映には再起動が要る。
  const needsRestart = (conversations: Settings["conversations"]) =>
    usesTriggerAll(conversations) && !messageContent;
  const schedulerApi = createSchedulerApi(api, { logger });
  const reloader = createReloader({
    load: () => loadSettings(config.configDir, config.idPrefix),
    apply: (next) => {
      settings = next;
      // VC ごとの autoJoin が変わりうるので、再読込のたびに揃える。sync は状況が同じなら何もしない。
      // voiceFollow は後で作るので遅延参照する。
      syncVoice();
      if (needsRestart(next.conversations)) {
        const notice =
          "trigger: all の設定が入ったが、発言の本文を受け取る設定は起動時に決まる。反映には再起動が要る。";
        logger.warn(notice);
        return [notice];
      }
      return [];
    },
    current: () => settings,
    sync: (target) =>
      syncSettings({
        // guild の cache が埋まる前 (起動時の最初の同期) は変数が空になるので、ready まで external は送らない。ready の後に 1 回送り直す。
        // 同期を待つ間に ready になりうるので、先頭で 1 回だけ読む。
        sendExternal: discordReady,
        syncSchedulers: () =>
          syncSchedulers({
            api: schedulerApi,
            idPrefix: config.idPrefix,
            definitions: target.schedulers.definitions,
          }),
        syncExternal: () =>
          syncExternalConversations({
            api,
            conversations: target.conversations,
            templateVars: () => templateVars.forGuild(),
            logger,
          }),
      }),
  });
  let discordReady = false;
  const syncVoice = () => {
    voiceFollow.sync().catch((error: unknown) => {
      logger.error("VC への出入りを揃えられなかった。", { err: error });
    });
  };
  const logSync = (label: string, result: ReloadSyncResult) => {
    logger.info(label, {
      "todaimori.scheduler.sync.registered_count": result.registered,
      "todaimori.scheduler.sync.removed_count": result.removed,
      // external の失敗は todaimori.external.sync.error_count が数える。
      "todaimori.scheduler.sync.error_count":
        result.errors.length - (result.externalErrorCount ?? 0),
    });
    for (const detail of result.errors) {
      logger.error("server との同期でエラーが出た。", {
        "todaimori.error.message": detail,
      });
    }
  };
  // 手元の設定を server と揃える。待たず、失敗しても動き続ける。
  const syncToServer = () => {
    reloader.sync().then(
      (result) => logSync("設定を server と揃えた。", result),
      (error: unknown) => {
        logger.error("設定を server と揃えられなかった。", { err: error });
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
        logger.error("設定を server と揃えられなかった。", {
          "todaimori.error.message": outcome.message,
        });
        break;
      case "done":
        for (const warning of outcome.settings.warnings) {
          logger.warn("設定の読み込みで警告が出た。", {
            "todaimori.warning.message": warning,
          });
        }
        logSettings("設定を読み直した。", outcome.settings);
        logSync("設定を server と揃えた。", outcome.sync);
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
  // 失敗の通知。その会話の channel へ、poster の直列キューに載せて投稿する。poster は後で作るので遅延参照する。
  // 投稿先が channel でない会話 (foreign・scheduler・invalid) には通知しない。投稿の失敗は poster がログに残す。
  const notifyFailure = (conversationId: string, notice: Notice): void => {
    const route = routeConversation(config.idPrefix, conversationId);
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
  // VC への出入り。client は後で作るので遅延参照する。
  // 応答の読み上げの、message ごとの状態。止めたことを伝える先でもあるので、voice より先に作る。
  const responder = createResponder();
  const voice = createVoice({
    logger,
    userIds: config.userIds,
    // 800 ms の無音で stream が終わる。
    subscribe: (connection, userId) =>
      (connection as VoiceConnection).receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
      }) as unknown as VoiceStreamLike,
    // poster は後で作るので遅延参照する。
    onUtterance: (utterance) => onUtterance(utterance),
    // speaker は後で作るので遅延参照する。
    onPlaybackEnded: () => {
      speaker?.stop();
      responder.stopped();
    },
    // 再生の口は接続の Ready の後に 1 回だけ作る。接続の subscription は再接続の遷移で残る。
    createPlayer: (connection) => {
      const player = createAudioPlayer();
      player.on("error", (error) => {
        logger.error("VC の再生でエラーが起きた。", { err: error });
      });
      (connection as VoiceConnection).subscribe(player);
      // 再生中の音声の解決。Idle になる (終わるか止められる) と解決する。
      let release: (() => void) | null = null;
      player.on("stateChange", (_previous, next) => {
        if (next.status === AudioPlayerStatus.Idle) {
          release?.();
        }
      });
      return {
        play: (pcm) =>
          new Promise<void>((resolve) => {
            release?.();
            release = () => {
              release = null;
              resolve();
            };
            try {
              player.play(
                createAudioResource(
                  Readable.from([pcm], { objectMode: false }),
                  {
                    inputType: StreamType.Raw,
                  },
                ),
              );
            } catch (error) {
              logger.error("VC の再生を始められなかった。", { err: error });
              release();
            }
          }),
        halt: () => {
          player.stop(true);
        },
      };
    },
    userChannel: (userId) => userChannel(userId),
    connect: (channelId) => {
      const guild = client.guilds.cache.get(config.guildId);
      if (guild === undefined) {
        throw new Error("ギルドが cache に無い。");
      }
      return joinVoiceChannel({
        channelId,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfMute: false,
        selfDeaf: false,
        debug: true,
      });
    },
    waitReady: async (connection) => {
      await entersState(
        connection as VoiceConnection,
        VoiceConnectionStatus.Ready,
        30_000,
      );
    },
    waitReconnect: async (connection) => {
      await Promise.race([
        entersState(
          connection as VoiceConnection,
          VoiceConnectionStatus.Signalling,
          5_000,
        ),
        entersState(
          connection as VoiceConnection,
          VoiceConnectionStatus.Connecting,
          5_000,
        ),
      ]);
    },
  });
  const userChannel = (userId: string) =>
    client.guilds.cache.get(config.guildId)?.voiceStates.cache.get(userId)
      ?.channelId ?? null;
  const voiceFollow = createVoiceFollow({
    logger,
    autoJoin: (channelId) =>
      resolveVoice(settings.conversations, channelId).autoJoin,
    userIds: config.userIds,
    userChannel,
    botChannel: () =>
      client.guilds.cache.get(config.guildId)?.members.me?.voice.channelId ??
      null,
    join: (userId) => voice.join(userId),
    leave: () => voice.leave(),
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
          restartRequired: needsRestart(settings.conversations),
        },
        place,
      ),
    listSchedulers: () => listAllSchedulers(schedulerApi),
    triggerScheduler: async (id) => (await schedulerApi.trigger(id)).status,
    // taskBridge は後で作るので遅延参照する。
    runTask: (name, place) => taskBridge.run(name, place),
    listTasks: () => taskBridge.list(),
    // 再読み込みで settings が差し替わるので、呼ぶたびに読む。
    listLocalSchedulers: () =>
      definitionSummaries(settings.schedulers.definitions),
    joinVoice: (userId) => voice.join(userId),
    leaveVoice: () => voice.leave(),
    // lifecycle は後で作るので遅延参照する。応答の送信を試みた後 (送信に失敗した場合も含む) にだけ呼ばれ、その時には作り終えている。
    restart: () => {
      logger.info("slash command で再起動する。");
      process.exitCode = 1;
      shutdown();
    },
  });
  // 部品と modal の submit は custom_id の種別で承認か質問の処理へ、それ以外は slash command へ渡す。
  // approvals と questions は poster と client の後に作るので、遅延参照する。
  const allowed = { guildId: config.guildId, userIds: config.userIds };
  const onInteraction = createInteractionEntry({
    allowed,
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
    allowed,
    logger,
    handle: bridge.send,
  });
  const client = createBot(logger, {
    onInteraction,
    onMessage,
    // bot 自身と許可しないユーザの変化は無視する。
    onVoiceStateUpdate: async (oldState, newState) => {
      if (newState.id === client.user?.id) {
        return;
      }
      // ミュートや配信の切り替えでも届く。入室・退室・移動のときだけ揃える。
      if (oldState.channelId === newState.channelId) {
        return;
      }
      const denial = authorize(
        { guildId: config.guildId, userIds: config.userIds },
        { userId: newState.id, guildId: newState.guild.id },
      );
      if (denial !== null) {
        return;
      }
      await voiceFollow.sync();
    },
    messageContent,
  });
  const templateVars = discordTemplateVars(
    client,
    { guildId: config.guildId },
    logger,
  );
  // 登録の失敗では起動を止めない。command が古いまま動くだけで、再起動すれば直せる。
  onceReady(client, (readyClient) => {
    syncVoice();
    // external の会話の設定を、guild の cache が埋まった今、初めて送る。
    discordReady = true;
    if (settings.conversations.externals.size > 0) {
      syncToServer();
    }
    registerCommands(readyClient, config.guildId, [todaimori.definition]).then(
      () => {
        logger.info("slash command を登録した。");
      },
      (error: unknown) => {
        logger.error("slash command の登録に失敗した。", { err: error });
      },
    );
  });
  const resolveChannel = discordChannels(client);
  const lookupPlace = discordPlaces(client);
  const poster = createPoster({
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    resolveChannel,
    logger,
    speaker: (correlationId) => speakers.take(correlationId),
  });
  // STT の URL が無ければ、発話を受信のログだけで捨てる。
  const onUtterance =
    config.sttUrl === null
      ? () => {}
      : createListener({
          logger,
          idPrefix: config.idPrefix,
          decode: decodeOpus,
          transcribe: createStt({
            url: config.sttUrl,
            fetch: globalThis.fetch,
            logger,
          }).transcribe,
          voiceSettings: (channelId) => {
            const { stt, chat } = resolveVoice(
              settings.conversations,
              channelId,
            );
            return { ...stt, postTranscript: chat.transcript };
          },
          poster,
          bridge,
          // 聞き取れた発話で読み上げを止める。speaker は後で作るので遅延参照する。
          onHeard: () => {
            speaker?.stop();
            responder.stopped();
          },
        });
  // TTS の URL が無ければ、応答を読み上げない。
  const speaker =
    config.ttsUrl === null
      ? null
      : (() => {
          const tts = createTts({
            url: config.ttsUrl,
            fetch: globalThis.fetch,
            logger,
          });
          return createSpeaker({
            logger,
            synthesize: (text, voicevox) => tts.synthesize(text, voicevox),
            play: (pcm) => voice.play(pcm),
            halt: () => voice.halt(),
          });
        })();
  const typing = createTyping({
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    resolveChannel,
    logger,
  });
  const pendingTable = createPendingTable();
  const answerApi = createAnswerApi(api);
  const approvals = createApprovals({
    idPrefix: config.idPrefix,
    poster,
    table: pendingTable,
    answers: answerApi,
    logger,
  });
  const questions = createQuestions({
    idPrefix: config.idPrefix,
    poster,
    table: pendingTable,
    answers: answerApi,
    logger,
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
    lookupPlace,
    queue: createSerialQueue(),
    notify: (id, notice) => notifyFailure(id, notice),
    isSchedulerConversation: (id) =>
      isSchedulerConversationId(config.idPrefix, id),
    logger,
    templateVars,
  });
  const taskBridge = createTaskBridge({
    api,
    idPrefix: config.idPrefix,
    guildId: config.guildId,
    tasks: () => settings.tasks,
    sender,
    lookupPlace,
    queue: createSerialQueue(),
    logger,
    templateVars,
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
            taskBridge.onEvent(event);
            // bot のいる VC の会話の応答だけを読み上げる。
            let decision: SpokenDecision = {
              sentences: [],
              voicevox: null,
              started: false,
              skipPost: false,
            };
            // bot のいる VC とその設定は 1 回だけ引き、判定と読み上げで使い回す。
            try {
              const voiceChannelId = voice.currentChannelId();
              const voiceSettings =
                voiceChannelId === null
                  ? null
                  : resolveVoice(settings.conversations, voiceChannelId);
              decision = responder.onEvent({
                event,
                ttsEnabled: speaker !== null,
                channelId: voiceChannelId,
                idPrefix: config.idPrefix,
                // VC にいなければ何も読まないので、値は使われない。
                response: voiceSettings?.chat.response ?? true,
                voicevox: voiceSettings?.voicevox ?? null,
              });
            } catch (error) {
              // 読み上げの判定の失敗で投稿を止めない。
              logger.error("イベントを読み上げへ渡せなかった。", {
                err: error,
                "todaimori.event.type": event.type,
              });
            }
            if (decision.skipPost) {
              logger.debug(
                "読み上げる応答なので、VC のチャットへの投稿を省いた。",
                {
                  "todaimori.conversation.id":
                    event.type === "message.created"
                      ? event.conversation.id
                      : undefined,
                },
              );
            } else {
              poster.onEvent(event);
            }
            try {
              if (decision.voicevox !== null) {
                if (decision.started) {
                  logger.info("VC で応答の読み上げを始めた。", {
                    "todaimori.voice.sentence_count": decision.sentences.length,
                  });
                }
                // message の最初の delta の時点で引いた設定で、その message の全部の文を合成する。
                speaker?.enqueue(decision.sentences, decision.voicevox);
              }
            } catch (error) {
              // 読み上げの失敗で投稿を止めない。
              logger.error("イベントを読み上げへ渡せなかった。", {
                err: error,
                "todaimori.event.type": event.type,
              });
            }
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
  // process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。
  // 終了処理の失敗は中で受け、未処理の rejection でプロセスを落とさない。
  // function 宣言なので、上の env からも参照できる。
  function shutdown() {
    lifecycle.shutdown().catch((error: unknown) => {
      logger.error("終了処理に失敗した。", { err: error });
      process.exitCode = 1;
    });
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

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
  // 水準が決まる前なので、下限は INFO に固定する。
  createLogger({ level: "INFO" }).error("設定の読み込みに失敗した。", {
    err: error,
  });
  process.exitCode = 1;
}

if (config !== undefined) {
  await run(config);
}
