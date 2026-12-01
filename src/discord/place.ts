import type { Client } from "discord.js";
import type { Place } from "../settings/resolve.ts";

export type PlaceLookup =
  | { kind: "ok"; guildId: string | null; place: Place }
  | { kind: "missing" } // fetch が null を返した
  | { kind: "unsendable" }; // category 等、メッセージを送れない channel

// discord.js の Client を channel ID から場所を引く関数の形に包む。
// 例外はそのまま投げ、呼び出し側の catch に任せる。
export function discordPlaces(
  client: Client,
): (channelId: string) => Promise<PlaceLookup> {
  return async (channelId) => {
    const channel = await client.channels.fetch(channelId);
    if (channel === null) {
      return { kind: "missing" };
    }
    if (!channel.isSendable()) {
      return { kind: "unsendable" };
    }
    const place: Place = channel.isThread()
      ? { kind: "thread", threadId: channel.id, parentId: channel.parentId }
      : { kind: "channel", channelId: channel.id };
    return {
      kind: "ok",
      guildId: channel.isDMBased() ? null : channel.guildId,
      place,
    };
  };
}
