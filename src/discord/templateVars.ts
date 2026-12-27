import type { Client } from "discord.js";
import type { Logger } from "../logging/logging.ts";
import { placeTargetId } from "../settings/resolve.ts";
import type { Place } from "../settings/resolve.ts";

export type TemplateVars = {
  // 会話の場所の変数。guild と channel (thread なら親も) を含む。
  forPlace(place: Place): Promise<Record<string, string>>;
  // guild だけの変数。送り先の channel を持たない会話で使う。
  forGuild(): Promise<Record<string, string>>;
};

// Discord の Client から system prompt のテンプレート変数を作る。
// 名前は cache からだけ引く。REST の fetch はしない (呼び出しは直列の送信キューの中で、待つと全会話が止まる)。
// 例外は投げない。cache に無い・名前が無いときは "" にして warn を 1 行出す。
export function discordTemplateVars(
  client: Pick<Client, "guilds" | "channels">,
  options: { guildId: string },
  logger: Logger,
): TemplateVars {
  const { guildId } = options;

  const guildVars = (): Record<string, string> => {
    const guild = client.guilds.cache.get(guildId);
    if (guild === undefined) {
      logger.warn("guild の名前を取得できなかった。", {
        "todaimori.discord.guild.id": guildId,
      });
    }
    return {
      "discord.guild.id": guildId,
      "discord.guild.name": guild?.name ?? "",
    };
  };

  // channel の名前を cache から引く。取れなければ "" にして warn を出す。
  const channelName = (channelId: string): string => {
    const channel = client.channels.cache.get(channelId);
    if (
      channel !== undefined &&
      "name" in channel &&
      typeof channel.name === "string"
    ) {
      return channel.name;
    }
    logger.warn("channel の名前を取得できなかった。", {
      "todaimori.discord.channel.id": channelId,
    });
    return "";
  };

  return {
    async forGuild() {
      return guildVars();
    },
    async forPlace(place) {
      const isThread = place.kind === "thread";
      const channelId = placeTargetId(place);
      const vars: Record<string, string> = {
        ...guildVars(),
        "discord.channel.id": channelId,
        "discord.channel.name": channelName(channelId),
        "discord.channel.type": isThread ? "thread" : "text",
      };
      if (isThread && place.parentId !== null) {
        vars["discord.channel.parent.id"] = place.parentId;
        vars["discord.channel.parent.name"] = channelName(place.parentId);
      }
      return vars;
    },
  };
}
