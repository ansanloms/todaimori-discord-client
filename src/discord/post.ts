import type { Client } from "discord.js";
import type { ServerEvent } from "@ansanloms/todaimori-server";
import type { Logger } from "../logger.ts";
import { createSerialQueue } from "./queue.ts";
import { routeConversation } from "./route.ts";
import { splitMessage } from "./split.ts";

export type ChannelLookup =
  | {
      kind: "ok";
      guildId: string | null;
      send(content: string): Promise<void>;
      sendTyping(): Promise<void>;
    }
  // fetch が null を返した。
  | { kind: "missing" }
  // メッセージを送れない種類。
  | { kind: "unsendable" };

export type PosterOptions = {
  idPrefix: string;
  guildId: string;
  resolveChannel(channelId: string): Promise<ChannelLookup>;
  logger: Logger;
  // drain() が送信待ちを待つ上限 (ミリ秒)。
  drainMs?: number;
};

export type Poster = {
  // 同期で返す。投稿は会話ごとに順に、裏で行う。例外は投げない。
  onEvent(event: ServerEvent): void;
  // 送信待ちを上限つきで流し切る。reject しない。
  drain(): Promise<void>;
};

type MessageCreated = Extract<ServerEvent, { type: "message.created" }>;
type Failure = Extract<ServerEvent, { type: "failure" }>;

const FAILURE_TEXT = "応答の生成に失敗した。";

export function createPoster(options: PosterOptions): Poster {
  const { logger } = options;
  const queue = createSerialQueue();
  const drainMs = options.drainMs ?? 5_000;
  // drain() が上限を過ぎたら立てる。client を破棄した後なので、送信中の応答の残りは送らない。
  let drainTimedOut = false;

  // 1 件の Message を送る。失敗したら残りの断片を捨て、例外は外へ出さない。
  const deliver = async (
    conversationId: string,
    channelId: string,
    pieces: string[],
  ) => {
    try {
      const channel = await options.resolveChannel(channelId);
      if (channel.kind === "missing") {
        logger.warn("投稿先の channel が見つからない。", {
          conversationId,
          channelId,
        });
        return;
      }
      if (channel.kind === "unsendable") {
        logger.warn("投稿先の channel にメッセージを送れない。", {
          conversationId,
          channelId,
        });
        return;
      }
      if (channel.guildId !== options.guildId) {
        logger.warn("投稿先の channel が対象外のギルドにある。", {
          conversationId,
          channelId,
          guildId: channel.guildId,
        });
        return;
      }
      for (const [index, piece] of pieces.entries()) {
        if (drainTimedOut) {
          logger.warn("送信待ちの上限を過ぎたため残りの断片を送らない。", {
            conversationId,
            channelId,
            skipped: pieces.length - index,
          });
          return;
        }
        await channel.send(piece);
      }
      logger.debug("投稿した。", {
        conversationId,
        channelId,
        pieces: pieces.length,
      });
    } catch (error) {
      logger.error("投稿に失敗した。", {
        conversationId,
        channelId,
        err: error,
      });
    }
  };

  const enqueue = (
    conversationId: string,
    channelId: string,
    pieces: string[],
  ) => {
    const accepted = queue.push(conversationId, () =>
      deliver(conversationId, channelId, pieces),
    );
    if (!accepted) {
      logger.warn("終了処理に入っているため投稿を受け付けない。", {
        conversationId,
      });
    }
  };

  const onMessageCreated = (event: MessageCreated) => {
    const conversationId = event.conversation.id;
    const route = routeConversation(options.idPrefix, conversationId);
    if (route.kind === "foreign" || route.kind === "scheduler") {
      logger.debug("対象外の会話の応答を捨てた。", {
        conversationId,
        route: route.kind,
      });
      return;
    }
    if (route.kind === "invalid") {
      logger.warn("会話 ID から投稿先を決められない。", { conversationId });
      return;
    }
    const text = event.message.text;
    const pieces = splitMessage(text);
    logger.debug("応答を受け取った。", {
      conversationId,
      text,
      textLength: text.length,
      pieces: pieces.length,
    });
    if (pieces.length === 0) {
      logger.debug("空白だけの応答なので投稿しない。", { conversationId });
      return;
    }
    enqueue(conversationId, route.channelId, pieces);
  };

  const onFailure = (event: Failure) => {
    const conversationId = event.conversation.id;
    const route = routeConversation(options.idPrefix, conversationId);
    if (route.kind === "foreign") {
      logger.debug("対象外の会話の失敗を捨てた。", { conversationId });
      return;
    }
    // detail は Discord へ出さず、ログにだけ残す。投稿先を決められなくても残す。
    logger.error("server が応答の生成の失敗を伝えた。", {
      conversationId,
      failureType: event.failure.type,
      title: event.failure.title,
      status: event.failure.status,
      detail: event.failure.detail,
    });
    if (route.kind === "invalid" || route.kind === "scheduler") {
      return;
    }
    enqueue(conversationId, route.channelId, [FAILURE_TEXT]);
  };

  const onEvent = (event: ServerEvent) => {
    try {
      if (event.type === "message.created") {
        onMessageCreated(event);
      } else if (event.type === "failure") {
        onFailure(event);
      }
    } catch (error) {
      logger.error("イベントの処理に失敗した。", { err: error });
    }
  };

  const drain = async () => {
    try {
      const result = await queue.close(drainMs);
      if (result.timedOut) {
        drainTimedOut = true;
        logger.warn("送信待ちを流し切る前に上限へ達した。", {
          pending: result.pending,
        });
      }
    } catch (error) {
      logger.error("送信待ちを流し切れなかった。", { err: error });
    }
  };

  return { onEvent, drain };
}

// discord.js の Client を resolveChannel の形に包む。例外はそのまま投げ、呼び出し側の catch に任せる。
export function discordChannels(
  client: Client,
): PosterOptions["resolveChannel"] {
  return async (channelId) => {
    const channel = await client.channels.fetch(channelId);
    if (channel === null) {
      return { kind: "missing" };
    }
    if (!channel.isSendable()) {
      return { kind: "unsendable" };
    }
    return {
      kind: "ok",
      guildId: channel.isDMBased() ? null : channel.guildId,
      send: async (content) => {
        await channel.send({ content, allowedMentions: { parse: [] } });
      },
      sendTyping: () => channel.sendTyping(),
    };
  };
}
