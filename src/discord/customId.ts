// custom_id の形は `<種別>:<鍵>:<操作>`。
// server の id は埋めない。id は不透明で、長さの上限が定義に無いため。

export const CUSTOM_ID_KINDS = ["ap"] as const;
export type CustomIdKind = (typeof CUSTOM_ID_KINDS)[number];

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

export type CustomId = {
  kind: CustomIdKind;
  key: string;
  action: CustomIdAction;
};

const KEY_PATTERN = /^[0-9a-z]+$/i;

export function buildCustomId(parts: CustomId): string {
  return `${parts.kind}:${parts.key}:${parts.action}`;
}

// 形に合わない文字列は undefined を返す。
export function parseCustomId(customId: string): CustomId | undefined {
  const fields = customId.split(":");
  if (fields.length !== 3) {
    return undefined;
  }
  const [kind, key, action] = fields as [string, string, string];
  if (!(CUSTOM_ID_KINDS as readonly string[]).includes(kind)) {
    return undefined;
  }
  if (!KEY_PATTERN.test(key)) {
    return undefined;
  }
  if (!(CUSTOM_ID_ACTIONS as readonly string[]).includes(action)) {
    return undefined;
  }
  return {
    kind: kind as CustomIdKind,
    key,
    action: action as CustomIdAction,
  };
}
