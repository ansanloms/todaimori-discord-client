import { ChannelType, type Client, type SendableChannels } from "discord.js";
import type { Place } from "../settings/resolve.ts";

export type PlaceLookup =
  | { kind: "ok"; guildId: string | null; place: Place }
  | { kind: "missing" } // fetch が null を返した
  | { kind: "unsendable" }; // category 等、メッセージを送れない channel

// channel を取り出す。null と、メッセージを送れない channel (category 等) を分ける。
// 例外はそのまま投げ、呼び出し側の catch に任せる。
export async function fetchSendable(
  client: Client,
  channelId: string,
): Promise<
  { kind: "missing" | "unsendable" } | { kind: "ok"; channel: SendableChannels }
> {
  const channel = await client.channels.fetch(channelId);
  if (channel === null) {
    return { kind: "missing" };
  }
  if (!channel.isSendable()) {
    return { kind: "unsendable" };
  }
  return { kind: "ok", channel };
}

// discord.js の Client を channel ID から場所を引く関数の形に包む。
// 例外はそのまま投げ、呼び出し側の catch に任せる。
export function discordPlaces(
  client: Client,
): (channelId: string) => Promise<PlaceLookup> {
  return async (channelId) => {
    const fetched = await fetchSendable(client, channelId);
    if (fetched.kind !== "ok") {
      return fetched;
    }
    const { channel } = fetched;
    const place: Place = channel.isThread()
      ? { kind: "thread", threadId: channel.id, parentId: channel.parentId }
      : {
          kind: "channel",
          channelId: channel.id,
          voice: channel.type === ChannelType.GuildVoice,
        };
    return {
      kind: "ok",
      guildId: channel.isDMBased() ? null : channel.guildId,
      place,
    };
  };
}
