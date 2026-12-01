export type Allowed = { guildId: string; userId: string };
export type Actor = { bot: boolean; userId: string; guildId: string | null };
export type Denial = "bot" | "guild" | "user";

// 通れば null、通らなければ拒否の理由を返す。判定の順は bot → guild → user。
// 理由はログのためのもので、利用者への応答文には出さない。
export function authorize(allowed: Allowed, actor: Actor): Denial | null {
  if (actor.bot) {
    return "bot";
  }
  // DM は guildId が null なので、ここで拒否される。
  if (actor.guildId !== allowed.guildId) {
    return "guild";
  }
  if (actor.userId !== allowed.userId) {
    return "user";
  }
  return null;
}
