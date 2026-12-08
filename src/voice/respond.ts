import type { ServerEvent } from "../server/events.ts";
import { conversationId } from "../settings/resolve.ts";
import { splitForSpeech } from "./speech.ts";

export type SpokenDecision = {
  // 読み上げる本文。読み上げない応答は null。
  spoken: string | null;
  // VC のチャットへの投稿を省くか。
  skipPost: boolean;
  // 読み上げる応答の会話 ID。読み上げない応答は null。
  conversationId: string | null;
};

// bot のいる VC の会話の応答を読み上げるか、投稿を省くかを決める。
// 投稿を省くのは、読み上げる文が 1 件以上ある応答に限る。
export function decideSpoken(options: {
  event: ServerEvent;
  ttsEnabled: boolean;
  channelId: string | null;
  idPrefix: string;
  response: boolean;
}): SpokenDecision {
  const { event, ttsEnabled, channelId, idPrefix, response } = options;
  const none = { spoken: null, skipPost: false, conversationId: null };
  if (
    !ttsEnabled ||
    event.type !== "message.created" ||
    channelId === null ||
    event.conversation.id !==
      conversationId(idPrefix, { kind: "channel", channelId, voice: true })
  ) {
    return none;
  }
  const text = event.message.text;
  if (splitForSpeech(text).length === 0) {
    return none;
  }
  return {
    spoken: text,
    skipPost: !response,
    conversationId: event.conversation.id,
  };
}
