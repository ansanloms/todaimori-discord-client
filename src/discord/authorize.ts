export type Allowed = { guildId: string; userIds: readonly string[] };
export type Actor = { userId: string; guildId: string | null };
export type Denial = "guild" | "user";

// 通れば null、通らなければ拒否の理由を返す。判定の順は guild → user。
// 理由はログのためのもので、利用者への応答文には出さない。
export function authorize(allowed: Allowed, actor: Actor): Denial | null {
  // DM は guildId が null なので、ここで拒否される。
  if (actor.guildId !== allowed.guildId) {
    return "guild";
  }
  if (!allowed.userIds.includes(actor.userId)) {
    return "user";
  }
  return null;
}
