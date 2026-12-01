import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Client, Interaction } from "discord.js";
import { interactionTypeName } from "./interactions.ts";
import type { Logger } from "../logger.ts";

export type Reply = { content: string };

export type Context<Env> = {
  env: Env;
  channelId: string;
  text(content: string): Reply;
};

export type Handler<Env> = (c: Context<Env>) => Promise<Reply>;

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

type Entry<Env extends { logger: Logger }> =
  | { kind: "command"; description: string; handler: Handler<Env> }
  | { kind: "group"; description: string; sub: Commands<Env> };

// サブコマンドとグループを宣言する。名前・説明・処理を 1 箇所に置き、
// 登録用の定義と振り分けの両方を slashCommand がここから導く。
export class Commands<Env extends { logger: Logger }> {
  // 同じ階層の名前は、サブコマンドとグループで共有する。Discord が同じ階層での重複を許さないため。
  readonly #entries = new Map<string, Entry<Env>>();

  get entries(): ReadonlyMap<string, Entry<Env>> {
    return this.#entries;
  }

  command(name: string, description: string, handler: Handler<Env>): this {
    this.#add(name, { kind: "command", description, handler });
    return this;
  }

  route(sub: Commands<Env>): this;
  route(name: string, description: string, sub: Commands<Env>): this;
  route(
    first: string | Commands<Env>,
    description?: string,
    sub?: Commands<Env>,
  ): this {
    if (typeof first === "string") {
      if (description === undefined || sub === undefined) {
        throw new Error("グループには説明と定義が要る。");
      }
      this.#add(first, { kind: "group", description, sub });
      return this;
    }
    for (const [name, entry] of first.#entries) {
      this.#add(name, entry);
    }
    return this;
  }

  #add(name: string, entry: Entry<Env>): void {
    if (this.#entries.has(name)) {
      throw new Error(`同じ階層に同じ名前が既にある: ${name}`);
    }
    this.#entries.set(name, entry);
  }
}

export function slashCommand<Env extends { logger: Logger }>(
  name: string,
  description: string,
  app: Commands<Env>,
) {
  const builder = new SlashCommandBuilder()
    .setName(name)
    .setDescription(description);
  // 振り分けの表。鍵は「stop」「scheduler list」の形で、ログの項目にもそのまま使う。
  const table = new Map<string, Handler<Env>>();

  for (const [subName, entry] of app.entries) {
    if (entry.kind === "command") {
      builder.addSubcommand((subcommand) =>
        subcommand.setName(subName).setDescription(entry.description),
      );
      table.set(subName, entry.handler);
      continue;
    }
    // Discord は command → グループ → サブコマンドまでしか入れ子を許さない。
    for (const [innerName, inner] of entry.sub.entries) {
      if (inner.kind === "group") {
        throw new Error(
          `グループの中にグループは掛けられない: ${subName} ${innerName}`,
        );
      }
      table.set(`${subName} ${innerName}`, inner.handler);
    }
    builder.addSubcommandGroup((group) => {
      group.setName(subName).setDescription(entry.description);
      for (const [innerName, inner] of entry.sub.entries) {
        if (inner.kind === "command") {
          group.addSubcommand((subcommand) =>
            subcommand.setName(innerName).setDescription(inner.description),
          );
        }
      }
      return group;
    });
  }

  const definition = builder.toJSON();

  return {
    definition,
    handler(env: Env): (interaction: Interaction) => Promise<void> {
      const { logger } = env;

      const dispatch = async (
        interaction: CommandInteraction,
      ): Promise<void> => {
        // 応答は 3 秒以内に要るので、処理の前に defer する。結果は本人にだけ見せる。
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const group = interaction.options.getSubcommandGroup(false);
        const subName = interaction.options.getSubcommand();
        const key = group === null ? subName : `${group} ${subName}`;

        const run = table.get(key);
        if (run === undefined) {
          await interaction.editReply({
            content: "未対応のサブコマンドである。",
          });
          return;
        }

        let content: string;
        try {
          const reply = await run({
            env,
            channelId: interaction.channelId,
            text: (text) => ({ content: text }),
          });
          content = reply.content;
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
          interaction.commandName !== name
        ) {
          logger.warn("対応する処理が無い interaction を受け取った。", {
            interactionType: interactionTypeName(interaction.type),
          });
          return;
        }
        await dispatch(interaction);
      };
    },
  };
}

type Definition = ReturnType<typeof slashCommand>["definition"];

// guild command として登録する。global command と違い、反映が即時である。
export async function registerCommands(
  client: Client<true>,
  guildId: string,
  definitions: Definition[],
): Promise<void> {
  await client.application.commands.set(definitions, guildId);
}
