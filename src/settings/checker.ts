import { DISCORD_ID_PATTERN } from "./discordId.ts";
import { PERMISSION_MODES } from "./types.ts";
import type {
  ChatSettings,
  PermissionMode,
  SttSettings,
  VoicevoxSettings,
} from "./types.ts";
import { CHAT_FIELDS, STT_FIELDS, VOICEVOX_FIELDS } from "./voiceFields.ts";
import type { Fields } from "./voiceFields.ts";

// frontmatter の検査。不備はメッセージの配列で返す。
export class Checker {
  readonly problems: string[] = [];
  private readonly filePath: string;
  private readonly frontmatter: Record<string, unknown>;

  constructor(
    filePath: string,
    frontmatter: Record<string, unknown>,
    allowedKeys: readonly string[],
  ) {
    this.filePath = filePath;
    this.frontmatter = frontmatter;
    for (const key of Object.keys(frontmatter)) {
      if (!allowedKeys.includes(key)) {
        this.fail(`未知のキー ${key} がある。`);
      }
    }
  }

  fail(message: string): void {
    this.problems.push(`${this.filePath}: ${message}`);
  }

  string(key: string): string | undefined {
    const value = this.frontmatter[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "string" || value.trim() === "") {
      this.fail(`${key} は空でない文字列である必要がある。`);
      return undefined;
    }
    return value;
  }

  // 候補の表示名は 1 行でしか出せないので、行を分ける文字 (CR・LF・VT・FF・NEL・LS・PS) を含む説明は誤りにする。
  description(): string | undefined {
    const value = this.string("description");
    if (value === undefined) {
      return undefined;
    }
    if (/[\r\n\v\f\u0085\u2028\u2029]/.test(value)) {
      this.fail("description は 1 行である必要がある。");
      return undefined;
    }
    return value;
  }

  requiredString(key: string): string | undefined {
    if (this.frontmatter[key] === undefined) {
      this.fail(`${key} は必須である。`);
      return undefined;
    }
    return this.string(key);
  }

  trigger(): "all" | "mention" | undefined {
    const value = this.frontmatter.trigger;
    if (value === undefined) {
      return undefined;
    }
    if (value !== "all" && value !== "mention") {
      this.fail(`trigger は "all" か "mention" である必要がある。`);
      return undefined;
    }
    return value;
  }

  permissionMode(): PermissionMode | undefined {
    const value = this.frontmatter.permissionMode;
    if (value === undefined) {
      return undefined;
    }
    const mode = PERMISSION_MODES.find((m) => m === value);
    if (mode === undefined) {
      this.fail(
        `permissionMode は ${PERMISSION_MODES.join("・")} のいずれかである必要がある。`,
      );
      return undefined;
    }
    return mode;
  }

  // 省略は undefined。真偽値でなければ報告して undefined を返す。
  private boolean(key: string): boolean | undefined {
    const value = this.frontmatter[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "boolean") {
      this.fail(`${key} は真偽値である必要がある。`);
      return undefined;
    }
    return value;
  }

  mention(
    invalidMessage = "mention は真偽値か、数字だけの文字列である必要がある。",
  ): boolean | string | undefined {
    const value = this.frontmatter.mention;
    if (value === undefined || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      // 桁の大きい数値は丸められているので、文字列に直して使わない。
      this.fail(
        `mention が数値になっている。丸められている恐れがあるので、引用符で囲んで文字列にする。`,
      );
      return undefined;
    }
    if (typeof value !== "string" || !DISCORD_ID_PATTERN.test(value)) {
      this.fail(invalidMessage);
      return undefined;
    }
    return value;
  }

  general(): boolean | undefined {
    return this.boolean("general");
  }

  once(): boolean {
    return this.boolean("once") ?? false;
  }

  autoJoin(): boolean | undefined {
    return this.boolean("autoJoin");
  }

  // 入れ子の mapping stt を読む。省いた項目は省いたままにし、不正な値は報告して省く。
  stt(): Partial<SttSettings> | undefined {
    return this.mapping("stt", STT_FIELDS);
  }

  // 入れ子の mapping voicevox を読む。省いた項目は省いたままにし、不正な値は報告して省く。
  voicevox(): Partial<VoicevoxSettings> | undefined {
    return this.mapping("voicevox", VOICEVOX_FIELDS);
  }

  // 入れ子の mapping chat を読む。省いた項目は省いたままにし、不正な値は報告して省く。
  chat(): Partial<ChatSettings> | undefined {
    return this.mapping("chat", CHAT_FIELDS);
  }

  private mapping<T>(name: string, fields: Fields<T>): Partial<T> | undefined {
    const result: Partial<T> = {};
    const value = this.frontmatter[name];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.fail(`${name} は mapping である必要がある。`);
      return undefined;
    }
    const block = value as Record<string, unknown>;
    for (const key of Object.keys(block)) {
      if (!Object.hasOwn(fields, key)) {
        this.fail(`${name} に未知のキー ${key} がある。`);
      }
    }
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const raw = block[key];
      if (raw === undefined) {
        continue;
      }
      const parsed = fields[key].parse(raw);
      if (parsed === undefined) {
        this.fail(fields[key].message);
      } else {
        result[key] = parsed;
      }
    }
    return result;
  }

  // 不正な値は報告して undefined を返す。呼び出し側は mode に依る検査を飛ばす。
  mode(): "ephemeral" | "conversation" | undefined {
    const value = this.frontmatter.mode;
    if (value === undefined) {
      return "ephemeral";
    }
    if (value !== "ephemeral" && value !== "conversation") {
      this.fail(`mode は "ephemeral" か "conversation" である必要がある。`);
      return undefined;
    }
    return value;
  }

  channel(): string | undefined {
    const value = this.frontmatter.channel;
    if (value === undefined) {
      return undefined;
    }
    if (typeof value === "number") {
      // 桁の大きい数値は丸められているので、文字列に直して使わない。
      this.fail(
        `channel が数値になっている。丸められている恐れがあるので、引用符で囲んで文字列にする。`,
      );
      return undefined;
    }
    if (typeof value !== "string" || !DISCORD_ID_PATTERN.test(value)) {
      this.fail("channel は数字だけの文字列である必要がある。");
      return undefined;
    }
    return value;
  }

  has(key: string): boolean {
    return this.frontmatter[key] !== undefined;
  }
}
