import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Client, Interaction } from "discord.js";
import { interactionTypeName } from "./interactions.ts";
import type { Logger } from "../logger.ts";

const COMMAND_NAME = "todaimori";

export const commandDefinition = new SlashCommandBuilder()
  .setName(COMMAND_NAME)
  .setDescription("todaimori を操作する。")
  .addSubcommand((subcommand) =>
    subcommand.setName("stop").setDescription("この場所の会話の実行を止める。"),
  )
  .toJSON();

// guild command として登録する。global command と違い、反映が即時である。
export async function registerCommands(
  client: Client<true>,
  guildId: string,
): Promise<void> {
  await client.application.commands.set([commandDefinition], guildId);
}

// thread の中で打った場合、channelId は thread の ID になる。
// thread は親 channel とは別の会話として扱うので、そのまま会話 ID に使う。
export function conversationId(idPrefix: string, channelId: string): string {
  return `${idPrefix}:${channelId}`;
}

export type CommandHandlerDeps = {
  logger: Logger;
  idPrefix: string;
  // server の応答の status を返す。
  stopConversation: (id: string) => Promise<number>;
};

// 振り分けが使う interaction のメンバだけを持つ型。テストで素のオブジェクトを渡すため。
export type CommandInteraction = {
  channelId: string;
  options: {
    getSubcommandGroup(required: false): string | null;
    getSubcommand(): string;
  };
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
};

type SubcommandHandler = (interaction: CommandInteraction) => Promise<string>;

export function createCommandHandler(
  deps: CommandHandlerDeps,
): (interaction: Interaction) => Promise<void> {
  const { logger, idPrefix, stopConversation } = deps;

  const table = new Map<string, SubcommandHandler>([
    [
      "stop",
      async (interaction) => {
        const id = conversationId(idPrefix, interaction.channelId);
        const status = await stopConversation(id);
        if (status === 204) {
          return "実行を止めた。";
        }
        if (status === 404) {
          return "この場所の会話はまだ無い。";
        }
        logger.error("会話の停止に失敗した。", { status, conversationId: id });
        return `停止に失敗した (status ${status})。`;
      },
    ],
  ]);

  const dispatch = async (interaction: CommandInteraction): Promise<void> => {
    // 応答は 3 秒以内に要るので、処理の前に defer する。結果は本人にだけ見せる。
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const group = interaction.options.getSubcommandGroup(false);
    const name = interaction.options.getSubcommand();
    const key = group === null ? name : `${group} ${name}`;

    const run = table.get(key);
    if (run === undefined) {
      await interaction.editReply({ content: "未対応のサブコマンドである。" });
      return;
    }

    let content: string;
    try {
      content = await run(interaction);
    } catch (error) {
      logger.error("サブコマンドの処理に失敗した。", {
        err: error,
        subcommand: key,
      });
      content = "処理に失敗した。";
    }
    await interaction.editReply({ content });
  };

  return async (interaction) => {
    if (
      !interaction.isChatInputCommand() ||
      interaction.commandName !== COMMAND_NAME
    ) {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        interactionType: interactionTypeName(interaction.type),
      });
      return;
    }
    await dispatch(interaction);
  };
}
