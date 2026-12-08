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

// autocomplete の候補。value は絞り込みと handler に届く値で、description は表示名に添える。
export type Candidate = { value: string; description?: string };

// 文字列の必須引数。name は Discord の制約 (小文字、1〜32 文字) に従う。検査は builder の setName が行う。
// candidates を持つ引数は autocomplete になる。3 秒以内に応答する必要があるので、同期の関数に限る。
// 候補は強制されないので、候補に無い値も handler に届く。
export type StringOption<Env> = {
  name: string;
  description: string;
  candidates?: (env: Env) => readonly Candidate[];
};

export type Context<Env> = {
  env: Env;
  // thread の中で打った場合は thread の場所になる。
  place: Place;
  // 実行者の ID。
  userId: string;
  // 宣言した引数の値を返す。宣言に無い名前は throw する。
  option(name: string): string;
  // after を渡すと、応答を送る試行の後に呼ぶ。応答の送信に失敗しても呼ぶ。
  text(content: string, options?: { after: () => void }): Reply;
};

export type Handler<Env> = (c: Context<Env>) => Promise<Reply>;

// 振り分けが使う interaction のメンバだけを持つ型。テストで素のオブジェクトを渡すため。
export type CommandInteraction = {
  channelId: string;
  user: { id: string };
  // thread が cache に無いと null になる。
  channel: {
    isThread(): boolean;
    parentId?: string | null;
    type: number;
  } | null;
  options: {
    getSubcommandGroup(required: false): string | null;
    getSubcommand(): string;
    getString(name: string, required: true): string;
  };
  deferReply(options: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
};

// autocomplete の振り分けが使う interaction のメンバだけを持つ型。
export type AutocompleteInteraction = {
  responded: boolean;
  options: {
    getSubcommandGroup(required: false): string | null;
    getSubcommand(): string;
    getFocused(getFull: true): { name: string; value: string };
  };
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
};

// autocomplete の候補の上限と、1 つの名前の長さの上限 (Discord の制約)。
const MAX_CHOICES = 25;
const MAX_CHOICE_LENGTH = 100;

// 候補の表示名。説明があれば添え、上限を超えたら 99 文字に切って … を付ける。
function choiceName(value: string, description: string | undefined): string {
  const name = description === undefined ? value : `${value} — ${description}`;
  if (name.length <= MAX_CHOICE_LENGTH) {
    return name;
  }
  return `${truncate(name, MAX_CHOICE_LENGTH - 1)}…`;
}

type Entry<Env extends { logger: Logger }> =
  | {
      kind: "command";
      description: string;
      options: readonly StringOption<Env>[];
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
    options: readonly StringOption<Env>[],
    handler: Handler<Env>,
  ): this;
  command(
    name: string,
    description: string,
    third: Handler<Env> | readonly StringOption<Env>[],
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
    { handler: Handler<Env>; options: readonly StringOption<Env>[] }
  >();

  // サブコマンドを描く。引数は全て必須の文字列である。
  const describe = (
    subcommand: SlashCommandSubcommandBuilder,
    subName: string,
    entry: { description: string; options: readonly StringOption<Env>[] },
  ) => {
    subcommand.setName(subName).setDescription(entry.description);
    for (const option of entry.options) {
      subcommand.addStringOption((o) => {
        o.setName(option.name)
          .setDescription(option.description)
          .setRequired(true);
        // 候補を持つ引数にだけ autocomplete を立てる。持たない引数の定義は変えない。
        if (option.candidates !== undefined) {
          o.setAutocomplete(true);
        }
        return o;
      });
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

      // 表の鍵を作る。「stop」「scheduler list」の形。
      const keyOf = (interaction: {
        options: {
          getSubcommandGroup(required: false): string | null;
          getSubcommand(): string;
        };
      }): string => {
        const group = interaction.options.getSubcommandGroup(false);
        const subName = interaction.options.getSubcommand();
        return group === null ? subName : `${group} ${subName}`;
      };

      const dispatch = async (
        interaction: CommandInteraction,
      ): Promise<void> => {
        // 応答は 3 秒以内に要るので、処理の前に defer する。結果は本人にだけ見せる。
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const key = keyOf(interaction);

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
            userId: interaction.user.id,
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

      // autocomplete に候補を返す。defer は無い。入力値は機微になりうるのでログに載せない。
      const complete = async (
        interaction: AutocompleteInteraction,
      ): Promise<void> => {
        const key = keyOf(interaction);
        try {
          const focused = interaction.options.getFocused(true);
          const candidates = table
            .get(key)
            ?.options.find((o) => o.name === focused.name)?.candidates;
          if (candidates === undefined) {
            await interaction.respond([]);
            return;
          }
          const typed = focused.value.toLowerCase();
          const choices = candidates(env)
            .filter(
              ({ value }) =>
                value.length <= MAX_CHOICE_LENGTH &&
                value.toLowerCase().includes(typed),
            )
            .slice(0, MAX_CHOICES)
            .map(({ value, description }) => ({
              name: choiceName(value, description),
              value,
            }));
          await interaction.respond(choices);
        } catch (error) {
          logger.error("候補の応答に失敗した。", {
            err: error,
            "todaimori.discord.command.subcommand": key,
          });
          if (!interaction.responded) {
            try {
              await interaction.respond([]);
            } catch {
              // 空の応答も失敗したら、これ以上できない。
            }
          }
        }
      };

      return async (interaction) => {
        if (
          interaction.isChatInputCommand() &&
          interaction.commandName === name
        ) {
          await dispatch(interaction);
          return;
        }
        if (interaction.isAutocomplete() && interaction.commandName === name) {
          await complete(interaction);
          return;
        }
        logger.warn("対応する処理が無い interaction を受け取った。", {
          "todaimori.discord.interaction.type": interactionTypeName(
            interaction.type,
          ),
        });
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
