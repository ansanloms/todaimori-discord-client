import type { ServerEvent } from "../server/events.ts";
import type { Logger } from "../logger.ts";
import type { ChannelLookup } from "./post.ts";
import { routeConversation } from "./route.ts";
import type { SchedulerChannelResolver } from "./route.ts";

export type TypingOptions = {
  idPrefix: string;
  guildId: string;
  resolveChannel(channelId: string): Promise<ChannelLookup>;
  logger: Logger;
  // typing の送り直しの間隔 (ミリ秒)。Discord の表示は 10 秒で消えるので、それより短くする。
  intervalMs?: number;
  // 表示を始めてから出し続ける上限 (ミリ秒)。承認や質問の後に再開した場合は、そこから数え直す。
  // 実行中の会話が削除されると conversation.idle が流れないので、この上限で止める。
  maxMs?: number;
  // 定期実行の一時的な会話の投稿先を引く。省くと一時的な会話には表示しない。
  schedulerChannel?: SchedulerChannelResolver;
};

export type Typing = {
  // 同期で返す。送信は裏で行う。例外は投げない。
  onEvent(event: ServerEvent): void;
  // 全会話の表示を止める。
  stopAll(): void;
};

// active が true なら送り続けている。false で Map に残っているものは、その実行の間は送らない。
type Entry = {
  active: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  limitTimer: ReturnType<typeof setTimeout> | undefined;
};

export function createTyping(options: TypingOptions): Typing {
  const { logger } = options;
  const intervalMs = options.intervalMs ?? 8_000;
  const maxMs = options.maxMs ?? 30 * 60_000;
  const entries = new Map<string, Entry>();

  // タイマーを解除して休止にする。Map からは消さない。
  const pause = (entry: Entry) => {
    entry.active = false;
    clearTimeout(entry.timer);
    clearTimeout(entry.limitTimer);
    entry.timer = undefined;
    entry.limitTimer = undefined;
  };

  const remove = (conversationId: string) => {
    const entry = entries.get(conversationId);
    if (entry === undefined) {
      return;
    }
    pause(entry);
    entries.delete(conversationId);
  };

  // 開始の処理。await の後は、自分の Entry がまだ動作中かを確かめる。
  // 停止の後に同じ会話が始め直されても、古い処理は自分の Entry が動作中でないので抜ける。
  const start = async (
    conversationId: string,
    channelId: string,
    entry: Entry,
  ) => {
    try {
      const channel = await options.resolveChannel(channelId);
      if (!entry.active) {
        return;
      }
      if (channel.kind !== "ok" || channel.guildId !== options.guildId) {
        // 同じ channel への投稿の時点で poster が warn を出すので、ここは debug に留める。
        pause(entry);
        logger.debug("入力中の表示を出せない channel なので出さない。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.discord.channel.id": channelId,
          "todaimori.discord.channel.resolution": channel.kind,
          "todaimori.discord.guild.id":
            channel.kind === "ok" ? channel.guildId : undefined,
        });
        return;
      }
      const step = async () => {
        entry.timer = undefined;
        try {
          await channel.sendTyping();
        } catch (error) {
          if (!entry.active) {
            return;
          }
          pause(entry);
          logger.warn("入力中の表示を送れなかったので止める。", {
            "todaimori.conversation.id": conversationId,
            "todaimori.discord.channel.id": channelId,
            err: error,
          });
          return;
        }
        if (!entry.active) {
          return;
        }
        entry.timer = setTimeout(step, intervalMs);
      };
      await step();
    } catch (error) {
      if (!entry.active) {
        return;
      }
      pause(entry);
      logger.warn("入力中の表示を始められなかったので止める。", {
        "todaimori.conversation.id": conversationId,
        "todaimori.discord.channel.id": channelId,
        err: error,
      });
    }
  };

  const onRunning = (conversationId: string) => {
    if (entries.has(conversationId)) {
      return;
    }
    const route = routeConversation(
      options.idPrefix,
      conversationId,
      options.schedulerChannel,
    );
    if (route.kind !== "channel") {
      return;
    }
    const entry: Entry = {
      active: true,
      timer: undefined,
      limitTimer: undefined,
    };
    entries.set(conversationId, entry);
    entry.limitTimer = setTimeout(() => {
      entry.limitTimer = undefined;
      if (!entry.active) {
        return;
      }
      pause(entry);
      logger.info("入力中の表示の上限に達したので止める。", {
        "todaimori.conversation.id": conversationId,
        "todaimori.discord.typing.max_duration_ms": maxMs,
      });
    }, maxMs);
    logger.debug("入力中の表示を始める。", {
      "todaimori.conversation.id": conversationId,
      "todaimori.discord.channel.id": route.channelId,
    });
    void start(conversationId, route.channelId, entry);
  };

  // 答えを待つ間は止める。動作中の Entry は消し、次の conversation.running で始め直す。
  // 休止の Entry は残し、その実行の間は始め直さない。
  const onWaiting = (conversationId: string) => {
    const entry = entries.get(conversationId);
    if (entry === undefined || !entry.active) {
      return;
    }
    remove(conversationId);
    logger.debug("答えを待つので入力中の表示を止める。", {
      "todaimori.conversation.id": conversationId,
    });
  };

  const onIdle = (conversationId: string) => {
    if (!entries.has(conversationId)) {
      return;
    }
    remove(conversationId);
    logger.debug("会話が idle になったので入力中の表示を止める。", {
      "todaimori.conversation.id": conversationId,
    });
  };

  const onEvent = (event: ServerEvent) => {
    try {
      switch (event.type) {
        case "conversation.running":
          onRunning(event.conversation.id);
          break;
        case "conversation.idle":
          onIdle(event.conversation.id);
          break;
        case "approval.requested":
          onWaiting(event.approval.conversation.id);
          break;
        case "question.requested":
          onWaiting(event.question.conversation.id);
          break;
        default:
          break;
      }
    } catch (error) {
      logger.error("入力中の表示の更新に失敗した。", { err: error });
    }
  };

  const stopAll = () => {
    const count = entries.size;
    for (const entry of entries.values()) {
      pause(entry);
    }
    entries.clear();
    if (count > 0) {
      logger.debug("全会話の入力中の表示を止める。", {
        "todaimori.discord.typing.conversation_count": count,
      });
    }
  };

  return { onEvent, stopAll };
}
