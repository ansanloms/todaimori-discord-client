import type { ServerEvent } from "../server/events.ts";
import type { VoicevoxSettings } from "../settings/load.ts";
import { conversationId } from "../settings/resolve.ts";
import { createSentenceBuffer, splitForSpeech } from "./speech.ts";
import type { SentenceBuffer } from "./speech.ts";

export type SpokenDecision = {
  // 読み上げの待ちに積む文。無ければ空。
  sentences: string[];
  // sentences を合成する voicevox。sentences が空なら null。
  voicevox: VoicevoxSettings | null;
  // この message で最初に文を積むときだけ true。読み上げを始めたログを出す合図。
  started: boolean;
  // VC のチャットへの投稿を省くか。
  skipPost: boolean;
};

export type ResponderInput = {
  event: ServerEvent;
  ttsEnabled: boolean;
  // bot のいる VC。いなければ null。
  channelId: string | null;
  idPrefix: string;
  response: boolean;
  // channelId の VC の設定。message の最初の delta の時点の値をその message の全部の文に使う。
  voicevox: VoicevoxSettings | null;
};

export type Responder = {
  // event を受けて、積む文と投稿を省くかを返す。speaker や poster は呼ばない。
  onEvent(input: ResponderInput): SpokenDecision;
  // 読み上げを止めたことを伝える。受信中の message は、以後の delta と残りを読まない。
  stopped(): void;
};

type MessageState = {
  conversationId: string;
  buffer: SentenceBuffer;
  // 読み上げの待ちに積んだ文の数。
  spoken: number;
  stopped: boolean;
  voicevox: VoicevoxSettings;
  // 受けた delta の text をつないだ本文。止めた後の delta も足す。対象外で捨てた delta は足さない。
  received: string;
};

// bot のいる VC の会話の応答を、delta の文ごと (delta が無ければ message.created の全文) に読み上げる。
// 投稿を省くのは、その message で読み上げに積んだ文が 1 件以上あり、response が false で、
// 受けた delta をつないだ本文が message.created の全文と一致するときに限る。
export function createResponder(): Responder {
  // key は会話 ID と message ID。
  const states = new Map<string, MessageState>();
  const keyOf = (conversation: string, message: string) =>
    `${conversation}\n${message}`;

  return {
    onEvent: (input) => {
      const { event, ttsEnabled, channelId, idPrefix, response, voicevox } =
        input;
      const none: SpokenDecision = {
        sentences: [],
        voicevox: null,
        started: false,
        skipPost: false,
      };

      if (event.type === "conversation.idle" || event.type === "failure") {
        for (const [key, state] of states) {
          if (state.conversationId === event.conversation.id) {
            states.delete(key);
          }
        }
        return none;
      }
      if (event.type !== "message.delta" && event.type !== "message.created") {
        return none;
      }

      const target =
        ttsEnabled &&
        channelId !== null &&
        voicevox !== null &&
        event.conversation.id ===
          conversationId(idPrefix, { kind: "channel", channelId, voice: true });
      const key = keyOf(event.conversation.id, event.message.id);
      const state = states.get(key);

      if (event.type === "message.delta") {
        if (!target) {
          return none;
        }
        const current: MessageState = state ?? {
          conversationId: event.conversation.id,
          buffer: createSentenceBuffer(),
          spoken: 0,
          stopped: false,
          voicevox,
          received: "",
        };
        states.set(key, current);
        current.received += event.text;
        if (current.stopped) {
          return none;
        }
        const sentences = current.buffer.push(event.text);
        return take(current, sentences, false);
      }

      // message.created
      states.delete(key);
      if (state !== undefined) {
        const rest = target && !state.stopped ? state.buffer.flush() : [];
        // 本文が全文と一致しないなら delta の一部を受け損ねている。読まなかった部分を残すため投稿する。
        return take(
          state,
          rest,
          !response && state.received === event.message.text,
        );
      }
      if (!target) {
        return none;
      }
      const sentences = splitForSpeech(event.message.text);
      return take(
        {
          conversationId: event.conversation.id,
          buffer: createSentenceBuffer(),
          spoken: 0,
          stopped: false,
          voicevox,
          received: "",
        },
        sentences,
        !response,
      );
    },
    stopped: () => {
      for (const state of states.values()) {
        state.stopped = true;
      }
    },
  };
}

// 積む文を数え、返す形にする。final なら、積んだ文の数で投稿を省くかを決める。
function take(
  state: MessageState,
  sentences: string[],
  skipIfSpoken: boolean,
): SpokenDecision {
  const started = state.spoken === 0 && sentences.length > 0;
  state.spoken += sentences.length;
  return {
    sentences,
    voicevox: sentences.length > 0 ? state.voicevox : null,
    started,
    skipPost: skipIfSpoken && state.spoken > 0,
  };
}
