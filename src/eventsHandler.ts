// server のイベントを、状態・表示・bridge・読み上げ・投稿へ振り分ける。
import type { Bridges } from "./bridgeWiring.ts";
import type { DiscordOutput } from "./discord/output.ts";
import type { Speakers } from "./discord/speakers.ts";
import type { Logger } from "./logging/logging.ts";
import type { EventsHandler, ServerEvent } from "./server/events.ts";
import type { EventState } from "./server/state.ts";
import { resolveVoice } from "./settings/resolve.ts";
import type { SettingsStore } from "./settingsSync.ts";
import { readAloudAndPost, type SpokenDecision } from "./voice/respond.ts";
import type { VoiceWiring } from "./voiceWiring.ts";

export type EventsHandlerDeps = {
  logger: Logger;
  idPrefix: string;
  store: Pick<SettingsStore, "current">;
  state: Pick<EventState, "apply" | "reset">;
  speakers: Pick<Speakers, "onEvent">;
  bridges: {
    scheduler: Pick<Bridges["scheduler"], "onEvent">;
    task: Pick<Bridges["task"], "onEvent">;
  };
  voice: {
    voice: Pick<VoiceWiring["voice"], "currentChannelId">;
    responder: Pick<VoiceWiring["responder"], "onEvent">;
    speaker: VoiceWiring["speaker"];
  };
  output: {
    typing: Pick<DiscordOutput["typing"], "onEvent" | "stopAll">;
    poster: Pick<DiscordOutput["poster"], "onEvent" | "defer">;
    approvals: Pick<DiscordOutput["approvals"], "onEvent">;
    questions: Pick<DiscordOutput["questions"], "onEvent">;
  };
  syncToServer: () => void;
};

export function createEventsHandler(
  deps: EventsHandlerDeps,
): Required<EventsHandler> {
  const { logger, idPrefix, store, state, speakers, bridges, syncToServer } =
    deps;
  const { voice, responder, speaker } = deps.voice;
  const { typing, poster, approvals, questions } = deps.output;

  // 状態へ当て、再現のイベントかを返す。
  const applyState = (event: ServerEvent): boolean => {
    let duplicate = false;
    try {
      ({ duplicate } = state.apply(event));
      if (duplicate) {
        // input と答えは載せない。種別と ID だけを出す。
        logger.debug("再現のイベントを重複として扱った。", {
          "todaimori.event.type": event.type,
          "todaimori.approval.id":
            event.type === "approval.requested" ? event.approval.id : undefined,
          "todaimori.question.id":
            event.type === "question.requested" ? event.question.id : undefined,
        });
      }
    } catch (error) {
      // 状態の更新の失敗で投稿を止めない。
      logger.error("イベントを状態へ反映できなかった。", {
        err: error,
        "todaimori.event.type": event.type,
      });
    }
    return duplicate;
  };

  // bot のいる VC の会話の応答だけを読み上げる。
  const decideSpoken = (event: ServerEvent): SpokenDecision => {
    let decision: SpokenDecision = {
      sentences: [],
      voicevox: null,
      started: false,
      skipPost: false,
      results: [],
    };
    // bot のいる VC とその設定は 1 回だけ引き、判定と読み上げで使い回す。
    try {
      const voiceChannelId = voice.currentChannelId();
      const voiceSettings =
        voiceChannelId === null
          ? null
          : resolveVoice(store.current().conversations, voiceChannelId);
      decision = responder.onEvent({
        event,
        ttsEnabled: speaker !== null,
        channelId: voiceChannelId,
        idPrefix,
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
    return decision;
  };

  return {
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
      const duplicate = applyState(event);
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
      bridges.scheduler.onEvent(event);
      bridges.task.onEvent(event);
      readAloudAndPost({ logger, speaker, poster }, event, decideSpoken(event));
      speakers.onEvent(event);
      approvals.onEvent(event, { duplicate });
      questions.onEvent(event, { duplicate });
    },
  };
}
