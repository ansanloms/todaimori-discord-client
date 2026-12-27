export type ConversationFileName =
  | { kind: "general" }
  | { kind: "vc" }
  | { kind: "channel"; channelId: string }
  | { kind: "thread"; channelId: string }
  | { kind: "skip"; reason: string };

export type SchedulerFileName =
  { kind: "general" } | { kind: "definition"; name: string };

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
  mention?: boolean | string;
  general?: boolean; // false なら general.md の本文を足さない。general.md には書けない
  // 音声のキー。vc.md と個別ファイル (<名前>.<ID>.md) だけが持つ。書かれた分だけを持ち、書いていない項目は無い。
  autoJoin?: boolean;
  stt?: Partial<SttSettings>;
  voicevox?: Partial<VoicevoxSettings>;
  chat?: Partial<ChatSettings>;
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
  // 応答の先頭で mention を付けるユーザ ID。false は注入先の会話の ID も使わない。
  mention?: string | false;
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
