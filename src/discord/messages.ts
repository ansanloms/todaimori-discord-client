import type { Message } from "discord.js";
import { authorize } from "./authorize.ts";
import type { Allowed } from "./authorize.ts";
import type { Logger } from "../logger.ts";
import type { Place } from "../settings/resolve.ts";

export type IncomingAttachment = {
  name: string;
  contentType: string | null;
  size: number; // Discord が申告するバイト数
  url: string;
};

export type IncomingMessage = {
  place: Place;
  messageId: string;
  text: string; // bot への mention (bot 自身のロールへのものを含む) を除いて trim した本文
  mentioned: boolean;
  attachments: IncomingAttachment[]; // 発言での並び順。取得はしない
};

export type MessageEntryOptions = {
  allowed: Allowed;
  logger: Logger;
  // 判定を通った発言だけが渡る。
  handle: (message: IncomingMessage) => Promise<void>;
};

// 発言の入口。判定を通らない発言は handle に届かない。
export function createMessageEntry(
  options: MessageEntryOptions,
): (message: Message) => Promise<void> {
  return async (message) => {
    try {
      if (message.system) {
        return;
      }

      const denial = authorize(options.allowed, {
        bot: message.author.bot,
        userId: message.author.id,
        guildId: message.guildId,
      });
      if (denial !== null) {
        // trigger: all のギルドでは、ほかの人の発言のたびに出る。warn にはしない。
        options.logger.debug("許可されていない発言を無視した。", {
          "todaimori.authorization.denial_reason": denial,
          "todaimori.discord.user.id": message.author.id,
          "todaimori.discord.guild.id": message.guildId,
        });
        return;
      }

      const place: Place = message.channel.isThread()
        ? {
            kind: "thread",
            threadId: message.channelId,
            parentId: message.channel.parentId,
          }
        : { kind: "channel", channelId: message.channelId };

      const botId = message.client.user.id;
      // bot には同名の managed role があり、入力補完でロール側を選ぶこともある。引けないときはロールを判定しない。
      const roleId = message.guild?.members.me?.roles.botRole?.id;
      const mentioned =
        message.mentions.users.has(botId) ||
        (roleId !== undefined && message.mentions.roles.has(roleId));
      let content = message.content
        .replaceAll(`<@${botId}>`, "")
        .replaceAll(`<@!${botId}>`, "");
      if (roleId !== undefined) {
        content = content.replaceAll(`<@&${roleId}>`, "");
      }
      const text = content.trim();

      await options.handle({
        place,
        messageId: message.id,
        text,
        mentioned,
        attachments: [...message.attachments.values()].map((attachment) => ({
          name: attachment.name,
          contentType: attachment.contentType,
          size: attachment.size,
          url: attachment.url,
        })),
      });
    } catch (error) {
      options.logger.error("発言の処理に失敗した。", { err: error });
    }
  };
}
