// custom_id の形は `<種別>:<鍵>:<操作>`。select だけは `qs:<鍵>:sel:<添字>`。
// server の id は埋めない。id は不透明で、長さの上限が定義に無いため。

export const CUSTOM_ID_KINDS = ["ap", "qs"] as const;
export type CustomIdKind = (typeof CUSTOM_ID_KINDS)[number];

// 承認の操作。
export const CUSTOM_ID_ACTIONS = [
  "allow",
  "always",
  "deny",
  // 理由を付けて拒否するための modal を開くボタン。
  "reason",
  // その modal 自身。
  "reasonModal",
] as const;
export type CustomIdAction = (typeof CUSTOM_ID_ACTIONS)[number];

// 質問の操作 (select を除く)。
export const QUESTION_ACTIONS = [
  "send",
  // 自由入力の modal を開くボタン。
  "text",
  // 断る理由の modal を開くボタン。
  "decline",
  // それぞれの modal 自身。
  "textModal",
  "declineModal",
] as const;
export type QuestionAction = (typeof QUESTION_ACTIONS)[number];

export type CustomId =
  | { kind: "ap"; key: string; action: CustomIdAction }
  | { kind: "qs"; key: string; action: QuestionAction }
  // 問いごとの select。index は問いの位置 (0〜3)。
  | { kind: "qs"; key: string; action: "sel"; index: number };

const KEY_PATTERN = /^[0-9a-z]+$/i;
const INDEX_PATTERN = /^[0-3]$/;

export function buildCustomId(parts: CustomId): string {
  if (parts.kind === "qs" && parts.action === "sel") {
    return `${parts.kind}:${parts.key}:sel:${parts.index}`;
  }
  return `${parts.kind}:${parts.key}:${parts.action}`;
}

// 形に合わない文字列は undefined を返す。
export function parseCustomId(customId: string): CustomId | undefined {
  const fields = customId.split(":");
  if (fields.length !== 3 && fields.length !== 4) {
    return undefined;
  }
  const [kind, key, action, index] = fields as [
    string,
    string,
    string,
    string | undefined,
  ];
  if (!KEY_PATTERN.test(key)) {
    return undefined;
  }
  if (kind === "ap") {
    if (index !== undefined) {
      return undefined;
    }
    if (!(CUSTOM_ID_ACTIONS as readonly string[]).includes(action)) {
      return undefined;
    }
    return { kind, key, action: action as CustomIdAction };
  }
  if (kind === "qs") {
    if (action === "sel") {
      if (index === undefined || !INDEX_PATTERN.test(index)) {
        return undefined;
      }
      return { kind, key, action, index: Number(index) };
    }
    if (index !== undefined) {
      return undefined;
    }
    if (!(QUESTION_ACTIONS as readonly string[]).includes(action)) {
      return undefined;
    }
    return { kind, key, action: action as QuestionAction };
  }
  return undefined;
}
