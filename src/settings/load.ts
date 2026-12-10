import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DISCORD_ID_PATTERN } from "./discordId.ts";
import { parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";
import {
  isSchedulerName,
  RUN_ID_LENGTH,
  schedulerConversationId,
} from "./schedulerId.ts";
import { taskConversationId } from "./taskId.ts";

export type ConversationFileName =
  | { kind: "general" }
  | { kind: "vc" }
  | { kind: "channel"; channelId: string }
  | { kind: "thread"; channelId: string }
  | { kind: "external" }
  | { kind: "skip"; reason: string };

export type SchedulerFileName =
  | { kind: "general" }
  | { kind: "definition"; name: string };

// permissionMode の取りうる値。server の型との照合は src/bridge/send.ts で型検査に掛ける (settings/ は server/ を import できないため)。
export const PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "bypassPermissions",
  "plan",
  "dontAsk",
  "auto",
] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export type ConversationSettings = {
  path: string; // 絶対パス
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  trigger?: "all" | "mention";
  mention?: boolean;
  general?: boolean; // false なら general.md の本文を足さない。general.md には書けない
  // 音声のキー。vc.md と個別ファイル (<名前>.<ID>.md) だけが持つ。書かれた分だけを持ち、書いていない項目は無い。
  autoJoin?: boolean;
  stt?: Partial<SttSettings>;
  voicevox?: Partial<VoicevoxSettings>;
  chat?: Partial<ChatSettings>;
  body: string; // 無ければ ""
};

// どのチャンネルにも紐付かない会話。id は frontmatter で決まり、trigger と mention は持たない。
export type ExternalConversationSettings = ConversationSettings & {
  id: string;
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
  permissionMode?: PermissionMode;
  body: string;
};

export type SchedulerDefinition = {
  name: string;
  path: string;
  schedule: string;
  once: boolean; // 省略時 false
  // conversation は channel の既存の会話へ入力を足す。ephemeral は一時的な会話を作る。
  mode: "ephemeral" | "conversation";
  // conversation では必須。ephemeral では投稿先で、省くと投稿しない。
  channel?: string;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  // /todaimori scheduler trigger の候補に出す説明。1 行。
  description?: string;
  body: string; // server の input。空は不可
};

export type TaskGeneralSettings = {
  path: string;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  body: string; // system prompt。無ければ ""
};

export type TaskDefinition = {
  name: string;
  path: string;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  // /todaimori task run の候補に出す説明。1 行。
  description?: string;
  body: string; // 入力。空は不可
};

// 定義の名前と説明。候補の表示と一覧に使う。
export type DefinitionSummary = { name: string; description?: string };

// 名前をキーにした定義の Map から、名前の辞書順で名前と説明を返す。説明が無い定義では description を省く。
export function definitionSummaries(
  definitions: ReadonlyMap<string, { description?: string }>,
): DefinitionSummary[] {
  return [...definitions.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, definition]) => {
      const summary: DefinitionSummary = { name };
      if (definition.description !== undefined) {
        summary.description = definition.description;
      }
      return summary;
    });
}

export type SttSettings = {
  language: string;
  segmentOverrunSec: number;
  boilerplates: string[];
};

export function defaultStt(): SttSettings {
  return { language: "ja", segmentOverrunSec: 1, boilerplates: [] };
}

export type VoicevoxSettings = {
  speaker: number;
  // null は上書きしない (audio_query が返す値のまま)。
  speedScale: number | null;
  pitchScale: number | null;
  intonationScale: number | null;
};

export function defaultVoicevox(): VoicevoxSettings {
  return {
    speaker: 3,
    speedScale: null,
    pitchScale: null,
    intonationScale: null,
  };
}

export type ChatSettings = {
  // 聞き取った文を VC のチャットに投稿するか。
  transcript: boolean;
  // 読み上げた応答を VC のチャットに投稿するか。
  response: boolean;
};

export function defaultChat(): ChatSettings {
  return { transcript: true, response: true };
}

export type Settings = {
  conversations: {
    general: GeneralConversationSettings;
    channels: Map<string, ConversationSettings>; // キーは channelId
    threads: Map<string, ConversationSettings>; // キーは親 channelId
    vc: ConversationSettings | null; // VC の会話にだけ重ねる層。無ければ null
    externals: Map<string, ExternalConversationSettings>; // キーは会話 ID (frontmatter の id)
  };
  schedulers: {
    general: SchedulerGeneralSettings | null;
    definitions: Map<string, SchedulerDefinition>; // キーは名前
  };
  tasks: {
    general: TaskGeneralSettings | null;
    definitions: Map<string, TaskDefinition>; // キーは名前
  };
  warnings: string[];
};

const EXTENSION = ".md";
const THREAD_SUFFIX = ".thread";
const EXTERNAL_NAME = "external";
const GENERAL_FILE_NAME = "general.md";
const VC_FILE_NAME = "vc.md";
const CHAT_KEYS = ["transcript", "response"] as const;
const STT_KEYS = ["language", "segmentOverrunSec", "boilerplates"] as const;

const VOICEVOX_KEYS = [
  "speaker",
  "speedScale",
  "pitchScale",
  "intonationScale",
] as const;

// server の ID の上限。
const MAX_ID_LENGTH = 128;
// external の会話 ID に使える文字。PUT の URL のパスにそのまま入るので、区切りや % を含められない。
const EXTERNAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:.-]*$/;
// task の会話 ID に入る場所の ID の最大の桁数。Discord の ID は 10 進で最大 20 桁である。
const MAX_PLACE_ID_LENGTH = 20;

// conversations/ のファイル名を解釈する。label は読み捨て、最後の "." 以降を ID とする。
export function parseConversationFileName(
  fileName: string,
): ConversationFileName {
  if (fileName === GENERAL_FILE_NAME) {
    return { kind: "general" };
  }
  if (fileName === VC_FILE_NAME) {
    return { kind: "vc" };
  }

  let rest = fileName.slice(0, -EXTENSION.length);
  if (rest === EXTERNAL_NAME || rest.endsWith(`.${EXTERNAL_NAME}`)) {
    return { kind: "external" };
  }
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

// schedulers/ と tasks/ に共通のファイル名の解釈。ID の長さの見積もり (estimateId) だけが違う。
function parseNamedFileName(
  fileName: string,
  estimateId: (name: string) => string,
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
  const id = estimateId(name);
  if (id.length > MAX_ID_LENGTH) {
    throw new Error(
      `ファイル名 ${fileName} の名前から作る ID ${id} が ${MAX_ID_LENGTH} 文字を超える。`,
    );
  }
  return { kind: "definition", name };
}

// schedulers/ のファイル名を解釈する。名前は最後の "." 以降で、不正なら投げる。
export function parseSchedulerFileName(
  fileName: string,
  idPrefix: string,
): SchedulerFileName {
  // 発火時の一時的な会話の ID は "<prefix>:sched:<runId>:<channel>:<名前>" になる。runId の長さは固定である。
  // channel は frontmatter を読むまで分からないので、ここでは空として下限を見る。channel を含めた検査は frontmatter の解釈で行う。
  return parseNamedFileName(fileName, (name) =>
    schedulerConversationId(
      idPrefix,
      "0".repeat(RUN_ID_LENGTH),
      undefined,
      name,
    ),
  );
}

// tasks/ のファイル名を解釈する。名前は最後の "." 以降で、不正なら投げる。
export function parseTaskFileName(
  fileName: string,
  idPrefix: string,
): SchedulerFileName {
  // 実行時の会話の ID は "<prefix>:task:<runId>:<場所の ID>:<名前>" になる。場所の ID は最大の桁数で見積もる。
  return parseNamedFileName(fileName, (name) =>
    taskConversationId(
      idPrefix,
      "0".repeat(RUN_ID_LENGTH),
      "0".repeat(MAX_PLACE_ID_LENGTH),
      name,
    ),
  );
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

  mention(): boolean | undefined {
    return this.boolean("mention");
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
    const result: Partial<SttSettings> = {};
    const value = this.frontmatter.stt;
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.fail("stt は mapping である必要がある。");
      return undefined;
    }
    const block = value as Record<string, unknown>;
    for (const key of Object.keys(block)) {
      if (!(STT_KEYS as readonly string[]).includes(key)) {
        this.fail(`stt に未知のキー ${key} がある。`);
      }
    }
    const { language, segmentOverrunSec, boilerplates } = block;
    if (language !== undefined) {
      if (typeof language !== "string" || language.trim() === "") {
        this.fail("stt.language は空でない文字列である必要がある。");
      } else {
        result.language = language;
      }
    }
    if (segmentOverrunSec !== undefined) {
      if (
        typeof segmentOverrunSec !== "number" ||
        !Number.isFinite(segmentOverrunSec) ||
        segmentOverrunSec < 0
      ) {
        this.fail(
          "stt.segmentOverrunSec は 0 以上の有限の数値である必要がある。",
        );
      } else {
        result.segmentOverrunSec = segmentOverrunSec;
      }
    }
    if (boilerplates !== undefined) {
      if (
        !Array.isArray(boilerplates) ||
        !boilerplates.every((v) => typeof v === "string" && v.trim() !== "")
      ) {
        this.fail("stt.boilerplates は空でない文字列の配列である必要がある。");
      } else {
        result.boilerplates = [...(boilerplates as string[])];
      }
    }
    return result;
  }

  // 入れ子の mapping voicevox を読む。省いた項目は省いたままにし、不正な値は報告して省く。
  voicevox(): Partial<VoicevoxSettings> | undefined {
    const result: Partial<VoicevoxSettings> = {};
    const value = this.frontmatter.voicevox;
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.fail("voicevox は mapping である必要がある。");
      return undefined;
    }
    const block = value as Record<string, unknown>;
    for (const key of Object.keys(block)) {
      if (!(VOICEVOX_KEYS as readonly string[]).includes(key)) {
        this.fail(`voicevox に未知のキー ${key} がある。`);
      }
    }
    const { speaker } = block;
    if (speaker !== undefined) {
      if (
        typeof speaker !== "number" ||
        !Number.isInteger(speaker) ||
        speaker < 0
      ) {
        this.fail("voicevox.speaker は 0 以上の整数である必要がある。");
      } else {
        result.speaker = speaker;
      }
    }
    for (const key of [
      "speedScale",
      "pitchScale",
      "intonationScale",
    ] as const) {
      const scale = block[key];
      if (scale === undefined) {
        continue;
      }
      if (typeof scale !== "number" || !Number.isFinite(scale)) {
        this.fail(`voicevox.${key} は有限の数値である必要がある。`);
      } else {
        result[key] = scale;
      }
    }
    return result;
  }

  // 入れ子の mapping chat を読む。省いた項目は省いたままにし、不正な値は報告して省く。
  chat(): Partial<ChatSettings> | undefined {
    const result: Partial<ChatSettings> = {};
    const value = this.frontmatter.chat;
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.fail("chat は mapping である必要がある。");
      return undefined;
    }
    const block = value as Record<string, unknown>;
    for (const key of Object.keys(block)) {
      if (!(CHAT_KEYS as readonly string[]).includes(key)) {
        this.fail(`chat に未知のキー ${key} がある。`);
      }
    }
    for (const key of CHAT_KEYS) {
      const flag = block[key];
      if (flag === undefined) {
        continue;
      }
      if (typeof flag !== "boolean") {
        this.fail(`chat.${key} は真偽値である必要がある。`);
      } else {
        result[key] = flag;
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

const CONVERSATION_KEYS = [
  "model",
  "effort",
  "permissionMode",
  "trigger",
  "mention",
  "general",
] as const;
// external は Discord の発言を持たないので、trigger と mention を書けない。
const EXTERNAL_KEYS = [
  "id",
  "model",
  "effort",
  "permissionMode",
  "general",
] as const;
// vc.md と個別ファイルだけが書ける音声のキー。
const VOICE_KEYS = ["autoJoin", "stt", "voicevox", "chat"] as const;
const SCHEDULER_GENERAL_KEYS = ["model", "effort", "permissionMode"] as const;
const TASK_GENERAL_KEYS = ["model", "effort", "permissionMode"] as const;
const TASK_KEYS = [...TASK_GENERAL_KEYS, "description"] as const;
// 旧キー conversation は mode と channel に分かれた。未知のキーとは別の文面で知らせる。
const OLD_SCHEDULER_KEY = "conversation";
const SCHEDULER_KEYS = [
  "schedule",
  "once",
  "mode",
  "channel",
  "model",
  "effort",
  "permissionMode",
  "description",
] as const;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 存在しないときだけ無いものとして扱い、空の一覧を返す。それ以外の失敗は errors に積む。
async function listOptionalDir(
  dir: string,
  errors: string[],
): Promise<Entry[]> {
  try {
    return await listMarkdownFiles(dir, errors);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(
        `設定ディレクトリ ${dir} が読めない: ${describeError(error)}`,
      );
    }
    return [];
  }
}

type ModelOptions = {
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
};

// 定義されている model・effort・permissionMode だけを写す。
function copyModelOptions(target: ModelOptions, source: ModelOptions): void {
  if (source.model !== undefined) {
    target.model = source.model;
  }
  if (source.effort !== undefined) {
    target.effort = source.effort;
  }
  if (source.permissionMode !== undefined) {
    target.permissionMode = source.permissionMode;
  }
}

// 自身にも general にも model・effort が無ければ errors に積む。
function checkModelEffortResolved(
  errors: string[],
  filePath: string,
  own: ModelOptions,
  general: ModelOptions | null,
  generalPath: string,
): void {
  if (own.model === undefined && general?.model === undefined) {
    errors.push(
      `${filePath}: model が決まらない。自身か ${generalPath} に書く。`,
    );
  }
  if (own.effort === undefined && general?.effort === undefined) {
    errors.push(
      `${filePath}: effort が決まらない。自身か ${generalPath} に書く。`,
    );
  }
}

// 設定ディレクトリ (conversations/・schedulers/・tasks/) の md を読み込んで検査する。
// 不備は全件集めて 1 つの Error にまとめて投げる。状態は持たない。
export async function loadSettings(
  configDir: string,
  idPrefix: string,
): Promise<Settings> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const conversationsDir = path.join(configDir, "conversations");
  const schedulersDir = path.join(configDir, "schedulers");
  const tasksDir = path.join(configDir, "tasks");
  const legacyVoiceDir = path.join(configDir, "voices");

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

  // schedulers/ と tasks/ は存在しないときだけ無いものとして扱う。それ以外の失敗はエラーにする。
  const schedulerEntries = await listOptionalDir(schedulersDir, errors);
  const taskEntries = await listOptionalDir(tasksDir, errors);

  // voices/ は読まない。残っていたら知らせる。
  try {
    if ((await stat(legacyVoiceDir)).isDirectory()) {
      warnings.push(
        `${legacyVoiceDir}: voices/ は読まない。音声の設定は conversations/ の vc.md と個別ファイルに移す。`,
      );
    }
  } catch {
    // 読めないなら無いものとして扱う。
  }

  let generalFound = false;
  let general: ConversationSettings | null = null;
  let vc: ConversationSettings | null = null;
  const channels = new Map<string, ConversationSettings>();
  const threads = new Map<string, ConversationSettings>();
  const externals = new Map<string, ExternalConversationSettings>();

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

    if (parsedName.kind === "external") {
      const checker = new Checker(filePath, parsed.frontmatter, EXTERNAL_KEYS);
      const id = checker.requiredString("id");
      const model = checker.string("model");
      const effort = checker.string("effort");
      const permissionMode = checker.permissionMode();
      const generalFlag = checker.general();
      if (id !== undefined) {
        if (id.length > MAX_ID_LENGTH) {
          checker.fail(`id は ${MAX_ID_LENGTH} 文字以内である必要がある。`);
        }
        if (!EXTERNAL_ID_PATTERN.test(id)) {
          checker.fail(
            "id は英数字で始まり、英数字と _ : . - だけで書く必要がある。",
          );
        }
        // client 自身の会話 ID (<prefix>:<channelId>・sched:・task:) と衝突させない。
        if (id.startsWith(`${idPrefix}:`)) {
          checker.fail(`id は "${idPrefix}:" で始められない。`);
        }
      }
      errors.push(...checker.problems);
      if (id === undefined) {
        continue;
      }
      const external: ExternalConversationSettings = {
        id,
        path: filePath,
        body: parsed.body,
      };
      copyModelOptions(external, { model, effort, permissionMode });
      if (generalFlag !== undefined) {
        external.general = generalFlag;
      }
      const existing = externals.get(id);
      if (existing) {
        errors.push(
          `会話 ID ${id} を指すファイルが重複している: ${existing.path}, ${filePath}`,
        );
        continue;
      }
      externals.set(id, external);
      continue;
    }

    // 音声のキーは vc.md と個別ファイルだけが書ける。general.md と thread のファイルでは未知のキーになる。
    const takesVoice =
      parsedName.kind === "vc" || parsedName.kind === "channel";
    const checker = new Checker(
      filePath,
      parsed.frontmatter,
      takesVoice ? [...CONVERSATION_KEYS, ...VOICE_KEYS] : CONVERSATION_KEYS,
    );
    const settings: ConversationSettings = {
      path: filePath,
      body: parsed.body,
    };
    const model = checker.string("model");
    const effort = checker.string("effort");
    const permissionMode = checker.permissionMode();
    const trigger = checker.trigger();
    const mention = checker.mention();
    // general.md ではキー自体が書けないので、値の型は見ずキーの有無だけを見る。
    const generalFlag =
      parsedName.kind === "general" ? undefined : checker.general();
    copyModelOptions(settings, { model, effort, permissionMode });
    if (trigger !== undefined) {
      settings.trigger = trigger;
    }
    if (mention !== undefined) {
      settings.mention = mention;
    }
    if (takesVoice) {
      const autoJoin = checker.autoJoin();
      const stt = checker.stt();
      const voicevox = checker.voicevox();
      const chat = checker.chat();
      if (autoJoin !== undefined) {
        settings.autoJoin = autoJoin;
      }
      if (stt !== undefined) {
        settings.stt = stt;
      }
      if (voicevox !== undefined) {
        settings.voicevox = voicevox;
      }
      if (chat !== undefined) {
        settings.chat = chat;
      }
    }
    errors.push(...checker.problems);
    if (parsedName.kind === "general") {
      if (parsed.frontmatter.general !== undefined) {
        errors.push(`${filePath}: general は general.md には書けない。`);
      }
    } else if (generalFlag !== undefined) {
      settings.general = generalFlag;
    }

    if (parsedName.kind === "general") {
      general = settings;
      continue;
    }
    if (parsedName.kind === "vc") {
      vc = settings;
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
      const permissionMode = checker.permissionMode();
      copyModelOptions(settings, { model, effort, permissionMode });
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
    const description = checker.description();
    let model: string | undefined;
    let effort: string | undefined;
    let permissionMode: PermissionMode | undefined;
    if (mode !== "conversation") {
      model = checker.string("model");
      effort = checker.string("effort");
      permissionMode = checker.permissionMode();
    }
    if (mode === "conversation") {
      // 会話の設定は conversations/ から決まるので、定期実行側の model・effort・permissionMode は効かない。
      if (channel === undefined && !checker.has("channel")) {
        checker.fail("mode: conversation では channel が必須である。");
      }
      for (const key of ["model", "effort", "permissionMode"]) {
        if (checker.has(key)) {
          checker.fail(
            `mode: conversation では ${key} を書けない。会話の設定は conversations/ で決まる。`,
          );
        }
      }
    }
    errors.push(...checker.problems);
    if (parsed.body === "") {
      errors.push(
        `${filePath}: 本文が空である。本文は server への input になる。`,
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
    if (mode === "ephemeral" && channel !== undefined) {
      const id = schedulerConversationId(
        idPrefix,
        "0".repeat(RUN_ID_LENGTH),
        channel,
        parsedName.name,
      );
      if (id.length > MAX_ID_LENGTH) {
        errors.push(
          `${filePath}: 名前と channel から作る ID ${id} が ${MAX_ID_LENGTH} 文字を超える。`,
        );
        continue;
      }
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
    if (description !== undefined) {
      definition.description = description;
    }
    copyModelOptions(definition, { model, effort, permissionMode });
    definitions.set(parsedName.name, definition);
  }

  // ephemeral の定期実行は一時的な会話を作るので、model と effort が要る。
  for (const settings of definitions.values()) {
    const filePath = settings.path;
    if (settings.mode !== "ephemeral") {
      continue;
    }
    checkModelEffortResolved(
      errors,
      filePath,
      settings,
      schedulerGeneral,
      path.join(schedulersDir, GENERAL_FILE_NAME),
    );
  }

  let taskGeneral: TaskGeneralSettings | null = null;
  const taskDefinitions = new Map<string, TaskDefinition>();

  for (const { fileName, filePath } of taskEntries) {
    let parsedName: SchedulerFileName;
    try {
      parsedName = parseTaskFileName(fileName, idPrefix);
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

    // description は名前を持つ定義だけに書ける。
    const checker = new Checker(
      filePath,
      parsed.frontmatter,
      parsedName.kind === "general" ? TASK_GENERAL_KEYS : TASK_KEYS,
    );
    const model = checker.string("model");
    const effort = checker.string("effort");
    const permissionMode = checker.permissionMode();
    // general.md の description は未知のキーの誤りだけにするので、検査しない。
    const description =
      parsedName.kind === "general" ? undefined : checker.description();
    errors.push(...checker.problems);

    if (parsedName.kind === "general") {
      const settings: TaskGeneralSettings = {
        path: filePath,
        body: parsed.body,
      };
      copyModelOptions(settings, { model, effort, permissionMode });
      taskGeneral = settings;
      continue;
    }

    if (parsed.body === "") {
      errors.push(`${filePath}: 本文が空である。本文は task の入力になる。`);
    }
    const existing = taskDefinitions.get(parsedName.name);
    if (existing) {
      errors.push(
        `task ${parsedName.name} を指すファイルが重複している: ${existing.path}, ${filePath}`,
      );
      continue;
    }
    const definition: TaskDefinition = {
      name: parsedName.name,
      path: filePath,
      body: parsed.body,
    };
    copyModelOptions(definition, { model, effort, permissionMode });
    if (description !== undefined) {
      definition.description = description;
    }
    taskDefinitions.set(parsedName.name, definition);
  }

  // task は一時的な会話を作るので、model と effort が要る。
  for (const settings of taskDefinitions.values()) {
    const filePath = settings.path;
    checkModelEffortResolved(
      errors,
      filePath,
      settings,
      taskGeneral,
      path.join(tasksDir, GENERAL_FILE_NAME),
    );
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
      vc,
      externals,
    },
    schedulers: { general: schedulerGeneral, definitions },
    tasks: { general: taskGeneral, definitions: taskDefinitions },
    warnings,
  };
}
