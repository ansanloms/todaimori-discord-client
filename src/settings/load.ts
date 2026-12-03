import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DISCORD_ID_PATTERN } from "./discordId.ts";
import { parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";
import {
  isSchedulerName,
  RUN_ID_LENGTH,
  schedulerConversationId,
} from "./schedulerId.ts";

export type ConversationFileName =
  | { kind: "general" }
  | { kind: "channel"; channelId: string }
  | { kind: "thread"; channelId: string }
  | { kind: "skip"; reason: string };

export type SchedulerFileName =
  | { kind: "general" }
  | { kind: "definition"; name: string };

export type ConversationSettings = {
  path: string; // 絶対パス
  model?: string;
  effort?: string;
  trigger?: "all" | "mention";
  mention?: boolean;
  body: string; // 無ければ ""
};

// general.md は model と effort が必須で、loadSettings が読み込み時に保証する。
export type GeneralConversationSettings = ConversationSettings & {
  model: string;
  effort: string;
};

export type SchedulerGeneralSettings = {
  path: string;
  model?: string;
  effort?: string;
  body: string;
};

export type SchedulerDefinition = {
  name: string;
  path: string;
  schedule: string;
  once: boolean; // 省略時 false
  // conversation は channel の既存の会話へ入力を足す。ephemeral は一時的な会話を作る。
  // command は本文を client のホストでシェルコマンドとして実行し、stdout を channel へ投稿する。
  mode: "ephemeral" | "conversation" | "command";
  // conversation では必須。ephemeral と command では投稿先で、省くと投稿しない。
  channel?: string;
  model?: string;
  effort?: string;
  // mode が command のときの打ち切り時間 (秒)。正の整数。省略時の既定は実行側で当てる。
  timeout?: number;
  body: string; // server の input。command ではシェルコマンド。空は不可
};

export type Settings = {
  conversations: {
    general: GeneralConversationSettings;
    channels: Map<string, ConversationSettings>; // キーは channelId
    threads: Map<string, ConversationSettings>; // キーは親 channelId
  };
  schedulers: {
    general: SchedulerGeneralSettings | null;
    definitions: Map<string, SchedulerDefinition>; // キーは名前
  };
  warnings: string[];
};

const EXTENSION = ".md";
const THREAD_SUFFIX = ".thread";
const GENERAL_FILE_NAME = "general.md";

// server の ID の上限。
const MAX_ID_LENGTH = 128;

// conversations/ のファイル名を解釈する。label は読み捨て、最後の "." 以降を ID とする。
export function parseConversationFileName(
  fileName: string,
): ConversationFileName {
  if (fileName === GENERAL_FILE_NAME) {
    return { kind: "general" };
  }

  let rest = fileName.slice(0, -EXTENSION.length);
  let kind: "channel" | "thread" = "channel";
  if (rest.endsWith(THREAD_SUFFIX) && rest.length > THREAD_SUFFIX.length) {
    rest = rest.slice(0, -THREAD_SUFFIX.length);
    kind = "thread";
  }

  const channelId = rest.slice(rest.lastIndexOf(".") + 1);
  if (!DISCORD_ID_PATTERN.test(channelId)) {
    return {
      kind: "skip",
      reason: `ファイル名 ${fileName} の ID "${channelId}" が数字だけではないので読み飛ばす。`,
    };
  }
  return { kind, channelId };
}

// schedulers/ のファイル名を解釈する。名前は最後の "." 以降で、不正なら投げる。
export function parseSchedulerFileName(
  fileName: string,
  idPrefix: string,
): SchedulerFileName {
  if (fileName === GENERAL_FILE_NAME) {
    return { kind: "general" };
  }

  const rest = fileName.slice(0, -EXTENSION.length);
  const name = rest.slice(rest.lastIndexOf(".") + 1);
  if (name === "general") {
    throw new Error(`ファイル名 ${fileName} の名前 general は予約済みである。`);
  }
  if (!isSchedulerName(name)) {
    throw new Error(
      `ファイル名 ${fileName} の名前 "${name}" は英数字で始まり、英数字・_・:・- だけからなる必要がある。`,
    );
  }
  // 発火時の一時的な会話の ID は "<prefix>:sched:<runId>:<名前>" になる。runId の長さは固定である。
  const id = schedulerConversationId(idPrefix, "0".repeat(RUN_ID_LENGTH), name);
  if (id.length > MAX_ID_LENGTH) {
    throw new Error(
      `ファイル名 ${fileName} の名前から作る ID ${id} が ${MAX_ID_LENGTH} 文字を超える。`,
    );
  }
  return { kind: "definition", name };
}

type Entry = { fileName: string; filePath: string };

// 対象は ".md" で終わり "." で始まらない通常ファイルだけ。辞書順に返す。
// ディレクトリを読めなければ投げる。エントリごとの stat の失敗は errors に足して続ける。
async function listMarkdownFiles(
  dir: string,
  errors: string[],
): Promise<Entry[]> {
  const names = (await readdir(dir)).sort();
  const entries: Entry[] = [];
  for (const fileName of names) {
    if (fileName.startsWith(".") || !fileName.endsWith(EXTENSION)) {
      continue;
    }
    const filePath = path.join(dir, fileName);
    try {
      if ((await stat(filePath)).isFile()) {
        entries.push({ fileName, filePath });
      }
    } catch (error) {
      errors.push(`${filePath}: ${describeError(error)}`);
    }
  }
  return entries;
}

type Parsed = { frontmatter: Record<string, unknown>; body: string };

async function readMarkdown(filePath: string): Promise<Parsed> {
  const text = await readFile(filePath, "utf8");
  const { frontmatter, body } = splitFrontmatter(text);
  return { frontmatter: parseFrontmatter(frontmatter), body };
}

// frontmatter の検査。不備はメッセージの配列で返す。
class Checker {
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

  mention(): boolean | undefined {
    const value = this.frontmatter.mention;
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "boolean") {
      this.fail("mention は真偽値である必要がある。");
      return undefined;
    }
    return value;
  }

  once(): boolean {
    const value = this.frontmatter.once;
    if (value === undefined) {
      return false;
    }
    if (typeof value !== "boolean") {
      this.fail("once は真偽値である必要がある。");
      return false;
    }
    return value;
  }

  // 不正な値は報告して undefined を返す。呼び出し側は mode に依る検査を飛ばす。
  mode(): "ephemeral" | "conversation" | "command" | undefined {
    const value = this.frontmatter.mode;
    if (value === undefined) {
      return "ephemeral";
    }
    if (
      value !== "ephemeral" &&
      value !== "conversation" &&
      value !== "command"
    ) {
      this.fail(
        `mode は "ephemeral"・"conversation"・"command" のいずれかである必要がある。`,
      );
      return undefined;
    }
    return value;
  }

  // 正の整数の秒数。不正な値は報告して undefined を返す。
  timeout(): number | undefined {
    const value = this.frontmatter.timeout;
    if (value === undefined) {
      return undefined;
    }
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value > MAX_TIMEOUT_SECONDS
    ) {
      this.fail(
        `timeout は 1 以上 ${MAX_TIMEOUT_SECONDS} 以下の整数 (秒) である必要がある。`,
      );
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

// timeout の上限 (秒)。setTimeout の上限 (2147483647 ミリ秒) を超えると 1 ミリ秒で発火するので、その手前で止める。
const MAX_TIMEOUT_SECONDS = 2_147_483;
const CONVERSATION_KEYS = ["model", "effort", "trigger", "mention"] as const;
const SCHEDULER_GENERAL_KEYS = ["model", "effort"] as const;
// 旧キー conversation は mode と channel に分かれた。未知のキーとは別の文面で知らせる。
const OLD_SCHEDULER_KEY = "conversation";
const SCHEDULER_KEYS = [
  "schedule",
  "once",
  "mode",
  "channel",
  "model",
  "effort",
  "timeout",
] as const;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 設定ディレクトリ (conversations/・schedulers/) の md を読み込んで検査する。
// 不備は全件集めて 1 つの Error にまとめて投げる。状態は持たない。
export async function loadSettings(
  configDir: string,
  idPrefix: string,
): Promise<Settings> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const conversationsDir = path.join(configDir, "conversations");
  const schedulersDir = path.join(configDir, "schedulers");

  let conversationEntries: Entry[] = [];
  let conversationsReadable = true;
  try {
    conversationEntries = await listMarkdownFiles(conversationsDir, errors);
  } catch (error) {
    conversationsReadable = false;
    errors.push(
      `設定ディレクトリ ${conversationsDir} が読めない: ${describeError(error)}`,
    );
  }

  // schedulers/ は存在しないときだけ無いものとして扱う。それ以外の失敗はエラーにする。
  let schedulerEntries: Entry[] = [];
  try {
    schedulerEntries = await listMarkdownFiles(schedulersDir, errors);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(
        `設定ディレクトリ ${schedulersDir} が読めない: ${describeError(error)}`,
      );
    }
  }

  let generalFound = false;
  let general: ConversationSettings | null = null;
  const channels = new Map<string, ConversationSettings>();
  const threads = new Map<string, ConversationSettings>();

  for (const { fileName, filePath } of conversationEntries) {
    const parsedName = parseConversationFileName(fileName);
    if (parsedName.kind === "skip") {
      warnings.push(`${filePath}: ${parsedName.reason}`);
      continue;
    }

    if (parsedName.kind === "general") {
      generalFound = true;
    }

    let parsed: Parsed;
    try {
      parsed = await readMarkdown(filePath);
    } catch (error) {
      errors.push(`${filePath}: ${describeError(error)}`);
      continue;
    }

    const checker = new Checker(
      filePath,
      parsed.frontmatter,
      CONVERSATION_KEYS,
    );
    const settings: ConversationSettings = {
      path: filePath,
      body: parsed.body,
    };
    const model = checker.string("model");
    const effort = checker.string("effort");
    const trigger = checker.trigger();
    const mention = checker.mention();
    if (model !== undefined) {
      settings.model = model;
    }
    if (effort !== undefined) {
      settings.effort = effort;
    }
    if (trigger !== undefined) {
      settings.trigger = trigger;
    }
    if (mention !== undefined) {
      settings.mention = mention;
    }
    errors.push(...checker.problems);

    if (parsedName.kind === "general") {
      general = settings;
      continue;
    }
    const target = parsedName.kind === "thread" ? threads : channels;
    const label = parsedName.kind === "thread" ? "スレッド" : "チャンネル";
    const existing = target.get(parsedName.channelId);
    if (existing) {
      errors.push(
        `${label} ${parsedName.channelId} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    target.set(parsedName.channelId, settings);
  }

  const generalPath = path.join(conversationsDir, GENERAL_FILE_NAME);
  if (!generalFound) {
    // ディレクトリを読めなかったときは、その旨を既に報告している。
    if (conversationsReadable) {
      errors.push(`${generalPath}: 必須のファイルが無い。`);
    }
  } else if (general !== null) {
    if (general.model === undefined) {
      errors.push(`${generalPath}: model は必須である。`);
    }
    if (general.effort === undefined) {
      errors.push(`${generalPath}: effort は必須である。`);
    }
  }

  let schedulerGeneral: SchedulerGeneralSettings | null = null;
  const definitions = new Map<string, SchedulerDefinition>();

  for (const { fileName, filePath } of schedulerEntries) {
    let parsedName: SchedulerFileName;
    try {
      parsedName = parseSchedulerFileName(fileName, idPrefix);
    } catch (error) {
      errors.push(`${filePath}: ${describeError(error)}`);
      continue;
    }

    let parsed: Parsed;
    try {
      parsed = await readMarkdown(filePath);
    } catch (error) {
      errors.push(`${filePath}: ${describeError(error)}`);
      continue;
    }

    if (parsedName.kind === "general") {
      const checker = new Checker(
        filePath,
        parsed.frontmatter,
        SCHEDULER_GENERAL_KEYS,
      );
      const settings: SchedulerGeneralSettings = {
        path: filePath,
        body: parsed.body,
      };
      const model = checker.string("model");
      const effort = checker.string("effort");
      if (model !== undefined) {
        settings.model = model;
      }
      if (effort !== undefined) {
        settings.effort = effort;
      }
      errors.push(...checker.problems);
      schedulerGeneral = settings;
      continue;
    }

    // 旧キーは未知のキーの文面に混ぜず、置き換え先を示して 1 件だけ報告する。
    const { [OLD_SCHEDULER_KEY]: oldKey, ...restFrontmatter } =
      parsed.frontmatter;
    const checker = new Checker(filePath, restFrontmatter, SCHEDULER_KEYS);
    if (oldKey !== undefined) {
      checker.fail(
        `conversation は使えない。mode: conversation と channel に置き換える。`,
      );
    }
    const schedule = checker.requiredString("schedule");
    const once = checker.once();
    const mode = checker.mode();
    const channel = checker.channel();
    let model: string | undefined;
    let effort: string | undefined;
    let timeout: number | undefined;
    if (mode === "ephemeral" || mode === undefined) {
      model = checker.string("model");
      effort = checker.string("effort");
    }
    if (mode === "conversation") {
      // 会話の設定は conversations/ から決まるので、定期実行側の model・effort は効かない。
      if (channel === undefined && !checker.has("channel")) {
        checker.fail("mode: conversation では channel が必須である。");
      }
      for (const key of ["model", "effort"]) {
        if (checker.has(key)) {
          checker.fail(
            `mode: conversation では ${key} を書けない。会話の設定は conversations/ で決まる。`,
          );
        }
      }
    }
    if (mode === "command") {
      // LLM を使わないので、model・effort は効かない。
      for (const key of ["model", "effort"]) {
        if (checker.has(key)) {
          checker.fail(`mode: command では ${key} を書けない。`);
        }
      }
    }
    if (mode === "command") {
      timeout = checker.timeout();
    } else if (mode !== undefined && checker.has("timeout")) {
      // mode の誤りは報告済みなので、誤解させる報告を足さない。
      checker.fail("timeout は mode: command でだけ書ける。");
    }
    errors.push(...checker.problems);
    if (parsed.body === "") {
      errors.push(
        `${filePath}: 本文が空である。本文は server への input (mode: command ではシェルコマンド) になる。`,
      );
    }

    const existing = definitions.get(parsedName.name);
    if (existing) {
      errors.push(
        `定期実行 ${parsedName.name} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    if (mode === undefined) {
      // mode の誤りは報告済み。mode に依る検査は飛ばす。
      continue;
    }
    const definition: SchedulerDefinition = {
      name: parsedName.name,
      path: filePath,
      schedule: schedule ?? "",
      once,
      mode,
      body: parsed.body,
    };
    if (channel !== undefined) {
      definition.channel = channel;
    }
    if (model !== undefined) {
      definition.model = model;
    }
    if (effort !== undefined) {
      definition.effort = effort;
    }
    if (timeout !== undefined) {
      definition.timeout = timeout;
    }
    definitions.set(parsedName.name, definition);
  }

  // ephemeral の定期実行は一時的な会話を作るので、model と effort が要る。
  for (const settings of definitions.values()) {
    const filePath = settings.path;
    if (settings.mode !== "ephemeral") {
      continue;
    }
    if (settings.model === undefined && schedulerGeneral?.model === undefined) {
      errors.push(
        `${filePath}: model が決まらない。自身か ${path.join(schedulersDir, GENERAL_FILE_NAME)} に書く。`,
      );
    }
    if (
      settings.effort === undefined &&
      schedulerGeneral?.effort === undefined
    ) {
      errors.push(
        `${filePath}: effort が決まらない。自身か ${path.join(schedulersDir, GENERAL_FILE_NAME)} に書く。`,
      );
    }
  }

  // model と effort が無ければ errors に積まれている。後ろの 2 つは型を絞るための検査である。
  if (
    errors.length > 0 ||
    general === null ||
    general.model === undefined ||
    general.effort === undefined
  ) {
    throw new Error(
      `設定ディレクトリ ${configDir} に不備がある。\n${errors.join("\n")}`,
    );
  }

  return {
    conversations: {
      general: { ...general, model: general.model, effort: general.effort },
      channels,
      threads,
    },
    schedulers: { general: schedulerGeneral, definitions },
    warnings,
  };
}
