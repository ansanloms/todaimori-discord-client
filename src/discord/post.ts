import type {
  ActionRowBuilder,
  Client,
  MessageActionRowComponentBuilder,
} from "discord.js";
import type { ServerEvent } from "../server/events.ts";
import type { Logger } from "../logging/logging.ts";
import { fetchSendable, guildIdOf } from "./place.ts";
import { createSerialQueue } from "./queue.ts";
import { formatFailure } from "./notice.ts";
import { channelIdOrSkip, routeConversation } from "./route.ts";
import { splitMessage } from "./split.ts";
import { CONTENT_LIMIT } from "./text.ts";

// 部品付きのメッセージの部品。
export type MessageComponents =
  ActionRowBuilder<MessageActionRowComponentBuilder>[];

export type ComponentMessage = {
  content: string;
  components: MessageComponents;
};

export type OkChannel = {
  kind: "ok";
  guildId: string | null;
  // mentionUser があれば、その 1 人だけを通知の対象にする。
  send(content: string, options?: { mentionUser?: string }): Promise<void>;
  sendTyping(): Promise<void>;
  // 部品付きで投稿してメッセージ ID を返す。
  post(message: ComponentMessage): Promise<string>;
  // メッセージ ID で内容と部品を書き換える。
  edit(messageId: string, message: ComponentMessage): Promise<void>;
};

export type ChannelLookup =
  | OkChannel
  // fetch が null を返した。
  | { kind: "missing" }
  // メッセージを送れない種類。
  | { kind: "unsendable" };

export type PosterOptions = {
  idPrefix: string;
  guildId: string;
  resolveChannel(channelId: string): Promise<ChannelLookup>;
  logger: Logger;
  // correlationId から発話者 (返信の先頭で mention する相手) を引く。入力 1 件の最初の返信だけが相手を受け取る想定で、2 回目以降は undefined を返す。省くと mention を付けない。
  speaker?: (correlationId: string | undefined) => string | undefined;
  // drain() が送信待ちを待つ上限 (ミリ秒)。
  drainMs?: number;
};

export type Poster = {
  // 同期で返す。投稿は会話ごとに順に、裏で行う。例外は投げない。
  onEvent(event: ServerEvent): void;
  // 後で投稿する応答を受け取る。返す関数を呼ぶと、その時点の待ち行列に積む。呼ばなければ投稿せず、mention も使わない。
  defer(event: ServerEvent): () => void;
  // 会話の直列の待ち行列に task を積み、channel を検査して通れば呼ぶ。
  // task が完了したら true。channel を使えない・task が投げた・積めなかったときは false。reject しない。
  run(
    conversationId: string,
    channelId: string,
    task: (channel: OkChannel) => Promise<void>,
    // task が投げたときの error のログの文言。省くと「部品付きの投稿の処理に失敗した。」。
    failureMessage?: string,
  ): Promise<boolean>;
  // 送信待ちを上限つきで流し切る。reject しない。
  drain(): Promise<void>;
};

type MessageCreated = Extract<ServerEvent, { type: "message.created" }>;
type Failure = Extract<ServerEvent, { type: "failure" }>;

const FAILURE_TEXT = "応答の生成に失敗した。";

const stringOrUndefined = (value: unknown) =>
  typeof value === "string" ? value : undefined;

// ログの属性に載せる値。文字列はそのまま。undefined と null は載せない。それ以外は JSON の文字列にする。
// JSON にできない値 (関数・循環参照等) は String() にし、それも投げたら載せない。長さの上限はロガーが掛ける。
function loggable(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined || value === null) {
    return undefined;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return undefined;
    }
  }
}

// server のイベントは実行時に型を検査していない。欠けた形でも失敗の記録と通知が落ちないよう、読めるものだけを取り出す。
// failure は通知に使う値 (型が合うものだけ)。logged はログの属性に載せる値で、型が合わない値も文字列にして残す。
function readFailureEvent(event: unknown): {
  conversationId: string | undefined;
  failure: {
    detail: string | undefined;
  };
  logged: {
    type: string | undefined;
    title: string | undefined;
    status: number | undefined;
    detail: string | undefined;
  };
} {
  const { conversation, failure } = (event ?? {}) as {
    conversation?: { id?: unknown } | null;
    failure?: Record<string, unknown> | null;
  };
  const body = typeof failure === "object" && failure !== null ? failure : {};
  return {
    conversationId: stringOrUndefined(conversation?.id),
    failure: {
      detail: stringOrUndefined(body.detail),
    },
    logged: {
      type: loggable(body.type),
      title: loggable(body.title),
      status: typeof body.status === "number" ? body.status : undefined,
      detail: loggable(body.detail),
    },
  };
}

export function createPoster(options: PosterOptions): Poster {
  const { logger } = options;
  const queue = createSerialQueue();
  const drainMs = options.drainMs ?? 5_000;
  // drain() が上限を過ぎたら立てる。client を破棄した後なので、送信中の応答の残りは送らない。
  let drainTimedOut = false;
  // 引いた発話者。投稿に使ったら user を消す。後で投稿する応答は idle の後も参照する。
  const mentions = new Map<string | undefined, { user: string | undefined }>();

  // channel を引いて検査し、通れば task を呼ぶ。task が完了したら true。例外は外へ出さない。
  const withChannel = async (
    conversationId: string,
    channelId: string,
    task: (channel: OkChannel) => Promise<void>,
    failureMessage: string,
  ): Promise<boolean> => {
    try {
      const channel = await options.resolveChannel(channelId);
      if (channel.kind === "missing") {
        logger.warn("投稿先の channel が見つからない。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.discord.channel.id": channelId,
        });
        return false;
      }
      if (channel.kind === "unsendable") {
        logger.warn("投稿先の channel にメッセージを送れない。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.discord.channel.id": channelId,
        });
        return false;
      }
      if (channel.guildId !== options.guildId) {
        logger.warn("投稿先の channel が対象外のギルドにある。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.discord.channel.id": channelId,
          "todaimori.discord.guild.id": channel.guildId,
        });
        return false;
      }
      await task(channel);
      return true;
    } catch (error) {
      logger.error(failureMessage, {
        "todaimori.conversation.id": conversationId,
        "todaimori.discord.channel.id": channelId,
        err: error,
      });
      return false;
    }
  };

  // 1 件の Message を送る。失敗したら残りの断片を捨て、例外は外へ出さない。
  const deliver = async (
    conversationId: string,
    channelId: string,
    pieces: string[],
    mentionUser?: string,
  ) => {
    await withChannel(
      conversationId,
      channelId,
      async (channel) => {
        for (const [index, piece] of pieces.entries()) {
          if (drainTimedOut) {
            logger.warn("送信待ちの上限を過ぎたため残りの断片を送らない。", {
              "todaimori.conversation.id": conversationId,
              "todaimori.discord.channel.id": channelId,
              "todaimori.discord.post.skipped_count": pieces.length - index,
            });
            return;
          }
          // mention は先頭の断片だけに付ける。
          await channel.send(
            piece,
            index === 0 && mentionUser !== undefined
              ? { mentionUser }
              : undefined,
          );
        }
        logger.debug("投稿した。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.discord.channel.id": channelId,
          "todaimori.discord.post.piece_count": pieces.length,
        });
      },
      "投稿に失敗した。",
    );
  };

  const run: Poster["run"] = (
    conversationId,
    channelId,
    task,
    failureMessage = "部品付きの投稿の処理に失敗した。",
  ) =>
    new Promise<boolean>((resolve) => {
      const accepted = queue.push(conversationId, async () => {
        resolve(
          await withChannel(conversationId, channelId, task, failureMessage),
        );
      });
      if (!accepted) {
        logger.warn("終了処理に入っているため投稿を受け付けない。", {
          "todaimori.conversation.id": conversationId,
        });
        resolve(false);
      }
    });

  const enqueue = (
    conversationId: string,
    channelId: string,
    pieces: string[],
    mentionUser?: string,
  ) => {
    const accepted = queue.push(conversationId, () =>
      deliver(conversationId, channelId, pieces, mentionUser),
    );
    if (!accepted) {
      logger.warn("終了処理に入っているため投稿を受け付けない。", {
        "todaimori.conversation.id": conversationId,
      });
    }
  };

  // 受け取った時点の処理をして、投稿を待ち行列に積む関数を返す。
  const onMessageCreated = (event: MessageCreated): (() => void) => {
    const skip = () => {};
    const conversationId = event.conversation.id;
    const channelId = channelIdOrSkip(
      logger,
      options.idPrefix,
      conversationId,
      {
        dropped: "対象外の会話の応答を捨てた。",
        invalid: "会話 ID から投稿先を決められない。",
      },
    );
    if (channelId === undefined) {
      return skip;
    }
    const text = event.message.text;
    const pieces = splitMessage(text, CONTENT_LIMIT);
    logger.debug("応答を受け取った。", {
      "todaimori.conversation.id": conversationId,
      "todaimori.message.text": text,
      "todaimori.message.text_length": text.length,
      "todaimori.discord.post.piece_count": pieces.length,
    });
    if (pieces.length === 0) {
      logger.debug("空白だけの応答なので投稿しない。", {
        "todaimori.conversation.id": conversationId,
      });
      return skip;
    }
    // 発話者は idle で消えるので、非同期の投稿ではなく受け取った時点で引く。
    // 空白だけの応答では引かない (引くと、次の実際の応答に mention が付かない)。
    const { correlationId } = event;
    const taken = options.speaker?.(correlationId);
    if (taken !== undefined) {
      mentions.set(correlationId, { user: taken });
    }
    const mention = mentions.get(correlationId);
    return () => {
      // mention は実際に投稿する最初の応答に付ける。
      const user = mention?.user;
      if (mention === undefined || user === undefined) {
        enqueue(conversationId, channelId, pieces);
        return;
      }
      mention.user = undefined;
      const prefix = `<@${user}>\n`;
      const mentioned = splitMessage(text, CONTENT_LIMIT - prefix.length);
      mentioned[0] = prefix + mentioned[0];
      enqueue(conversationId, channelId, mentioned, user);
    };
  };

  const onFailure = (event: Failure) => {
    const { conversationId, failure, logged } = readFailureEvent(event);
    const failureAttributes = {
      "todaimori.failure.type": logged.type,
      "todaimori.failure.title": logged.title,
      "todaimori.failure.status": logged.status,
      "todaimori.failure.detail": logged.detail,
    };
    // 投稿先を決められないので通知はしない。ログには失敗の中身を残す。
    if (conversationId === undefined) {
      logger.error("server が応答の生成の失敗を伝えた。", failureAttributes);
      return;
    }
    const route = routeConversation(options.idPrefix, conversationId);
    if (route.kind === "foreign") {
      logger.debug("対象外の会話の失敗を捨てた。", {
        "todaimori.conversation.id": conversationId,
      });
      return;
    }
    // 投稿先を決められなくても、ログには残す。
    logger.error("server が応答の生成の失敗を伝えた。", {
      "todaimori.conversation.id": conversationId,
      ...failureAttributes,
    });
    if (route.kind === "invalid" || route.kind === "scheduler") {
      return;
    }
    enqueue(conversationId, route.channelId, [
      formatFailure({
        heading: FAILURE_TEXT,
        cause: failure.detail,
      }),
    ]);
  };

  const onEvent = (event: ServerEvent) => {
    try {
      if (event.type === "message.created") {
        onMessageCreated(event)();
      } else if (event.type === "failure") {
        onFailure(event);
      } else if (event.type === "conversation.idle") {
        mentions.delete(event.correlationId);
      }
    } catch (error) {
      logger.error("イベントの処理に失敗した。", { err: error });
    }
  };

  const defer: Poster["defer"] = (event) => {
    try {
      if (event.type === "message.created") {
        return onMessageCreated(event);
      }
    } catch (error) {
      logger.error("イベントの処理に失敗した。", { err: error });
    }
    return () => {};
  };

  const drain = async () => {
    try {
      const result = await queue.close(drainMs);
      if (result.timedOut) {
        drainTimedOut = true;
        logger.warn("送信待ちを流し切る前に上限へ達した。", {
          "todaimori.discord.post.pending_count": result.pending,
        });
      }
    } catch (error) {
      logger.error("送信待ちを流し切れなかった。", { err: error });
    }
  };

  return { onEvent, defer, run, drain };
}

// discord.js の Client を resolveChannel の形に包む。例外はそのまま投げ、呼び出し側の catch に任せる。
export function discordChannels(
  client: Client,
): PosterOptions["resolveChannel"] {
  return async (channelId) => {
    const fetched = await fetchSendable(client, channelId);
    if (fetched.kind !== "ok") {
      return fetched;
    }
    const { channel } = fetched;
    return {
      kind: "ok",
      guildId: guildIdOf(channel),
      send: async (content, sendOptions) => {
        // parse に users を入れると users 配列と併用できない。parse は空のまま、通知する 1 人だけを users に渡す。
        const mentionUser = sendOptions?.mentionUser;
        await channel.send({
          content,
          allowedMentions:
            mentionUser === undefined
              ? { parse: [] }
              : { parse: [], users: [mentionUser] },
        });
      },
      sendTyping: () => channel.sendTyping(),
      post: async (message) => {
        const sent = await channel.send({
          content: message.content,
          components: message.components,
          allowedMentions: { parse: [] },
        });
        return sent.id;
      },
      edit: async (messageId, message) => {
        await channel.messages.edit(messageId, {
          content: message.content,
          components: message.components,
          allowedMentions: { parse: [] },
        });
      },
    };
  };
}
