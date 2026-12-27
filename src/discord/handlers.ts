// client のイベントの handler の組み立て。
import type { Interaction, VoiceState } from "discord.js";
import type { Logger } from "../logging/logging.ts";
import type { Approvals } from "./approvals.ts";
import { authorize } from "./authorize.ts";
import type { Allowed } from "./authorize.ts";
import { onceReady } from "./bot.ts";
import type { BotOptions, createBot } from "./bot.ts";
import { todaimori } from "./commands/index.ts";
import { parseCustomId } from "./customId.ts";
import { createInteractionEntry } from "./interactions.ts";
import { createMessageEntry } from "./messages.ts";
import type { Questions } from "./questions.ts";
import { registerCommands } from "./slash.ts";
import type { VoiceFollow } from "./voice-follow.ts";

export function createBotHandlers(options: {
  allowed: Allowed;
  logger: Logger;
  client: { user: { id: string } | null };
  slash: (interaction: Interaction) => Promise<void>;
  pending: {
    approvals: Pick<Approvals, "handle">;
    questions: Pick<Questions, "handle">;
  };
  send: Parameters<typeof createMessageEntry>[0]["handle"];
  voiceFollow: VoiceFollow;
}): Omit<BotOptions, "messageContent"> {
  const { allowed, logger, client, slash, pending, send, voiceFollow } =
    options;
  // 部品と modal の submit は custom_id の種別で承認か質問の処理へ、それ以外は slash command へ渡す。
  const onInteraction = createInteractionEntry({
    allowed,
    logger,
    handle: (interaction) => {
      if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
        // 解釈できない custom_id は承認の処理が warn を出して捨てる。
        return parseCustomId(interaction.customId)?.kind === "qs"
          ? pending.questions.handle(interaction)
          : pending.approvals.handle(interaction);
      }
      return slash(interaction);
    },
  });
  const onMessage = createMessageEntry({ allowed, logger, handle: send });
  // bot 自身と許可しないユーザの変化は無視する。
  const onVoiceStateUpdate = async (
    oldState: VoiceState,
    newState: VoiceState,
  ) => {
    if (newState.id === client.user?.id) {
      return;
    }
    // ミュートや配信の切り替えでも届く。入室・退室・移動のときだけ揃える。
    if (oldState.channelId === newState.channelId) {
      return;
    }
    const denial = authorize(allowed, {
      userId: newState.id,
      guildId: newState.guild.id,
    });
    if (denial !== null) {
      return;
    }
    await voiceFollow.sync();
  };
  return { onInteraction, onMessage, onVoiceStateUpdate };
}

// ready になったら、VC への出入りを揃え、slash command を登録する。
// 登録の失敗では起動を止めない。command が古いまま動くだけで、再起動すれば直せる。
export function setUpOnReady(
  client: ReturnType<typeof createBot>,
  guildId: string,
  logger: Logger,
  syncVoice: () => void,
): void {
  onceReady(client, (readyClient) => {
    syncVoice();
    registerCommands(readyClient, guildId, [todaimori.definition]).then(
      () => {
        logger.info("slash command を登録した。");
      },
      (error: unknown) => {
        logger.error("slash command の登録に失敗した。", { err: error });
      },
    );
  });
}
