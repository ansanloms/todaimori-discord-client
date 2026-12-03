import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { SlashCommandSubcommandBuilder } from "discord.js";
import type { Client, Interaction } from "discord.js";
import { interactionTypeName } from "./interactions.ts";
import { truncate } from "./text.ts";
import type { Logger } from "../logger.ts";
import { placeOf } from "../settings/resolve.ts";
import type { Place } from "../settings/resolve.ts";

// after は、応答を送る試行の後に走る。応答の送信に失敗しても走る。
export type Reply = { content: string; after?: () => void };

// Discord の応答 (content) の上限。
const MAX_CONTENT_LENGTH = 2000;
const TRUNCATED_NOTICE = "\n(長いので以降を省いた。)";

// 上限を超える応答は、editReply が拒まれないよう末尾を切り、省いた旨を付ける。
function fitContent(content: string): string {
  if (content.length <= MAX_CONTENT_LENGTH) {
    return content;
  }
  // 切れ目がサロゲートペアの途中なら、truncate が 1 つ手前で切る。
  return (
    truncate(content, MAX_CONTENT_LENGTH - TRUNCATED_NOTICE.length) +
    TRUNCATED_NOTICE
  );
}

// 文字列の必須引数。name は Discord の制約 (小文字、1〜32 文字) に従う。検査は builder の setName が行う。
export type StringOption = { name: string; description: string };

export type Context<Env> = {
  env: Env;
  // thread の中で打った場合は thread の場所になる。
  place: Place;
  // 宣言した引数の値を返す。宣言に無い名前は throw する。
  option(name: string): string;
  // after を渡すと、応答を送る試行の後に呼ぶ。応答の送信に失敗しても呼ぶ。
  text(content: string, options?: { after: () => void }): Reply;
};

export type Handler<Env> = (c: Context<Env>) => Promise<Reply>;

// 振り分けが使う interaction のメンバだけを持つ型。テストで素のオブジェクトを渡すため。
export type CommandInteraction = {
  channelId: string;
  // thread が cache に無いと null になる。
  channel: { isThread(): boolean; parentId?: string | null } | null;
  options: {
    getSubcommandGroup(required: false): string | null;
    getSubcommand(): string;
    getString(name: string, required: true): string;
  };
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
};

type Entry<Env extends { logger: Logger }> =
  | {
      kind: "command";
      description: string;
      options: readonly StringOption[];
      handler: Handler<Env>;
    }
  | { kind: "group"; description: string; sub: Commands<Env> };

// サブコマンドとグループを宣言する。名前・説明・処理を 1 箇所に置き、
// 登録用の定義と振り分けの両方を slashCommand がここから導く。
export class Commands<Env extends { logger: Logger }> {
  // 同じ階層の名前は、サブコマンドとグループで共有する。Discord が同じ階層での重複を許さないため。
  readonly #entries = new Map<string, Entry<Env>>();

  get entries(): ReadonlyMap<string, Entry<Env>> {
    return this.#entries;
  }

  command(name: string, description: string, handler: Handler<Env>): this;
  command(
    name: string,
    description: string,
    options: readonly StringOption[],
    handler: Handler<Env>,
  ): this;
  command(
    name: string,
    description: string,
    third: Handler<Env> | readonly StringOption[],
    fourth?: Handler<Env>,
  ): this {
    if (typeof third === "function") {
      this.#add(name, {
        kind: "command",
        description,
        options: [],
        handler: third,
      });
      return this;
    }
    if (fourth === undefined) {
      throw new Error("引数を宣言したサブコマンドには処理が要る。");
    }
    this.#add(name, {
      kind: "command",
      description,
      options: third,
      handler: fourth,
    });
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
  const table = new Map<
    string,
    { handler: Handler<Env>; options: readonly StringOption[] }
  >();

  // サブコマンドを描く。引数は全て必須の文字列である。
  const describe = (
    subcommand: SlashCommandSubcommandBuilder,
    subName: string,
    entry: { description: string; options: readonly StringOption[] },
  ) => {
    subcommand.setName(subName).setDescription(entry.description);
    for (const option of entry.options) {
      subcommand.addStringOption((o) =>
        o
          .setName(option.name)
          .setDescription(option.description)
          .setRequired(true),
      );
    }
    return subcommand;
  };

  for (const [subName, entry] of app.entries) {
    if (entry.kind === "command") {
      builder.addSubcommand((subcommand) =>
        describe(subcommand, subName, entry),
      );
      table.set(subName, { handler: entry.handler, options: entry.options });
      continue;
    }
    // Discord は command → グループ → サブコマンドまでしか入れ子を許さない。
    for (const [innerName, inner] of entry.sub.entries) {
      if (inner.kind === "group") {
        throw new Error(
          `グループの中にグループは掛けられない: ${subName} ${innerName}`,
        );
      }
      table.set(`${subName} ${innerName}`, {
        handler: inner.handler,
        options: inner.options,
      });
    }
    builder.addSubcommandGroup((group) => {
      group.setName(subName).setDescription(entry.description);
      for (const [innerName, inner] of entry.sub.entries) {
        if (inner.kind === "command") {
          group.addSubcommand((subcommand) =>
            describe(subcommand, innerName, inner),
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
        let after: (() => void) | undefined;
        try {
          // 宣言した引数だけを読む。引数を持たないコマンドでは getString を呼ばない。
          const values = new Map<string, string>();
          for (const option of run.options) {
            values.set(
              option.name,
              interaction.options.getString(option.name, true),
            );
          }
          const reply = await run.handler({
            env,
            place: placeOf(interaction.channelId, interaction.channel),
            option: (optionName) => {
              const value = values.get(optionName);
              if (value === undefined) {
                throw new Error(`宣言に無い引数を読んだ: ${optionName}`);
              }
              return value;
            },
            text: (text, options) => ({
              content: text,
              after: options?.after,
            }),
          });
          content = reply.content;
          after = reply.after;
        } catch (error) {
          logger.error("サブコマンドの処理に失敗した。", {
            err: error,
            "todaimori.discord.command.subcommand": key,
          });
          content = "処理に失敗した。";
        }
        try {
          await interaction.editReply({ content: fitContent(content) });
        } finally {
          // 応答の送信に失敗しても呼ぶ。after の失敗は外へ漏らさない。
          try {
            after?.();
          } catch (error) {
            logger.error("応答の後の処理に失敗した。", {
              err: error,
              "todaimori.discord.command.subcommand": key,
            });
          }
        }
      };

      return async (interaction) => {
        if (
          !interaction.isChatInputCommand() ||
          interaction.commandName !== name
        ) {
          logger.warn("対応する処理が無い interaction を受け取った。", {
            "todaimori.discord.interaction.type": interactionTypeName(
              interaction.type,
            ),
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
