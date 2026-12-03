import { TimestampStyles, time } from "discord.js";
import { parseInstant } from "../time.ts";

// 文字数は string.length (UTF-16 code unit) で数える。

// index で切るとき、位置 index - 1 が上位、位置 index が下位のサロゲート (pair の間) なら 1 つ手前の位置を返す。
// それ以外は index をそのまま返す。
export function safeBoundary(text: string, index: number): number {
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  if (
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  ) {
    return index - 1;
  }
  return index;
}

// limit を超えるなら切る。切る位置が surrogate pair の間なら 1 つ手前で切る。
export function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  return text.slice(0, safeBoundary(text, Math.max(0, limit)));
}

// コードブロックが途中で閉じないよう、連続する ` の 2 つ目と 3 つ目の間にゼロ幅空白を挟む。
export function escapeCodeFence(text: string): string {
  return text.replace(/(`{2})(?=`)/g, "$1​");
}

// メッセージの content の上限。
export const CONTENT_LIMIT = 2000;

export const INVALID_NOTICE = "この投稿は無効になった。";
export const STOPPED_NOTICE =
  "client を止めた。待ちが残っていれば、起動し直したときに新しい投稿が出る。";
export const LOST_NOTICE = "期限を過ぎた。結果は受け取れなかった。";

// インラインコードに入れる値。` は途中で閉じないよう置き換え、改行は空白にする。
export function inline(value: string): string {
  return `\`${value.replace(/`/g, "'").replace(/\r?\n|\r/g, " ")}\``;
}

// 期限の行。期限が日時として読めなければ undefined。
export function deadlineLine(expiresAt: string): string | undefined {
  const instant = parseInstant(expiresAt);
  if (instant === undefined) {
    return undefined;
  }
  const seconds = Math.floor(instant.epochMilliseconds / 1000);
  return `期限: ${time(seconds, TimestampStyles.RelativeTime)} (${time(seconds, TimestampStyles.LongDateShortTime)})`;
}

// 古い投稿の本文。元の本文の末尾に無効の注記を足す。
export function staleContent(content: string): string {
  const suffix = `\n\n${INVALID_NOTICE}`;
  return truncate(content, CONTENT_LIMIT - suffix.length) + suffix;
}
