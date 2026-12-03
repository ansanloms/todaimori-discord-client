import type { Message } from "discord.js";
import { authorize } from "./authorize.ts";
import type { Allowed } from "./authorize.ts";
import type { Logger } from "../logger.ts";
import { placeOf } from "../settings/resolve.ts";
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
  authorId: string;
  authorIsBot: boolean;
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
        options.logger.debug("system message を無視した。", {
          "todaimori.discord.message.id": message.id,
          "todaimori.discord.channel.id": message.channelId,
        });
        return;
      }

      // 許可するユーザに client 自身を設定したとき、自分の返信を入力にして応答し続けるのを防ぐ。
      const botId = message.client.user.id;
      if (message.author.id === botId) {
        options.logger.debug("自分の発言を無視した。", {
          "todaimori.discord.message.id": message.id,
          "todaimori.discord.channel.id": message.channelId,
        });
        return;
      }

      const denial = authorize(options.allowed, {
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

      const place = placeOf(message.channelId, message.channel);

      // bot には同名の managed role があり、入力補完でロール側を選ぶこともある。引けないときはロールを判定しない。
      const roleId = message.guild?.members.me?.roles.botRole?.id;
      const userMentioned = message.mentions.users.has(botId);
      const roleMentioned =
        roleId !== undefined && message.mentions.roles.has(roleId);
      const mentioned = userMentioned || roleMentioned;
      const mentionKind = userMentioned
        ? "user"
        : roleMentioned
          ? "role"
          : "none";
      let content = message.content
        .replaceAll(`<@${botId}>`, "")
        .replaceAll(`<@!${botId}>`, "");
      if (roleId !== undefined) {
        content = content.replaceAll(`<@&${roleId}>`, "");
      }
      const text = content.trim();

      // 本文は載せない。文字数だけを出す。
      options.logger.debug("発言を受け取った。", {
        "todaimori.discord.message.id": message.id,
        "todaimori.discord.channel.id": message.channelId,
        "todaimori.discord.channel.kind": place.kind,
        "todaimori.discord.channel.parent_id":
          place.kind === "thread" ? (place.parentId ?? undefined) : undefined,
        "todaimori.discord.message.mention_kind": mentionKind,
        "todaimori.message.text_length": text.length,
      });

      await options.handle({
        place,
        messageId: message.id,
        authorId: message.author.id,
        authorIsBot: message.author.bot,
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
