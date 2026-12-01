import { InteractionType, MessageFlags } from "discord.js";
import type { Interaction } from "discord.js";
import { authorize } from "./authorize.ts";
import type { Allowed } from "./authorize.ts";
import type { Logger } from "../logger.ts";

export type InteractionEntryOptions = {
  allowed: Allowed;
  logger: Logger;
  // 判定を通った interaction だけが渡る。
  handle: (interaction: Interaction) => Promise<void>;
};

// interaction の種別名。名前が引けない種別は数値を返す。
export function interactionTypeName(type: InteractionType): string {
  return InteractionType[type] ?? String(type);
}

// interaction の入口。判定を通らない操作は handle に届かない。
export function createInteractionEntry(
  options: InteractionEntryOptions,
): (interaction: Interaction) => Promise<void> {
  return async (interaction) => {
    try {
      const denial = authorize(options.allowed, {
        bot: interaction.user.bot,
        userId: interaction.user.id,
        guildId: interaction.guildId,
      });

      if (denial !== null) {
        // 入力の中身 (引数・入力値・custom id) はログに載せない。
        options.logger.warn("許可されていない操作を拒否した。", {
          "todaimori.authorization.denial_reason": denial,
          "todaimori.discord.user.id": interaction.user.id,
          "todaimori.discord.guild.id": interaction.guildId,
          "todaimori.discord.interaction.type": interactionTypeName(
            interaction.type,
          ),
        });
        if (interaction.isRepliable()) {
          await interaction.reply({
            content: "この操作は許可されていない。",
            flags: MessageFlags.Ephemeral,
          });
        } else if (interaction.isAutocomplete()) {
          // autocomplete は reply を持たないので、空の候補を返す。
          await interaction.respond([]);
        }
        return;
      }

      await options.handle(interaction);
    } catch (error) {
      // 応答の期限切れなどで reject しても、未処理の rejection でプロセスを落とさない。
      options.logger.error("interaction の処理に失敗した。", { err: error });
    }
  };
}
