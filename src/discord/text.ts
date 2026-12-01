import { TimestampStyles, time } from "discord.js";

// 文字数は string.length (UTF-16 code unit) で数える。

// limit を超えるなら切る。切る位置が surrogate pair の間なら 1 つ手前で切る。
export function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  let end = Math.max(0, limit);
  if (end > 0) {
    const before = text.charCodeAt(end - 1);
    const after = text.charCodeAt(end);
    if (
      before >= 0xd800 &&
      before <= 0xdbff &&
      after >= 0xdc00 &&
      after <= 0xdfff
    ) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

// コードブロックが途中で閉じないよう、連続する ` の 2 つ目と 3 つ目の間にゼロ幅空白を挟む。
export function escapeCodeFence(text: string): string {
  return text.replace(/(`{2})(?=`)/g, "$1​");
}

// メッセージの content の上限。
export const CONTENT_LIMIT = 2000;

export const INVALID_NOTICE = "この投稿は無効になった。";

// インラインコードに入れる値。` は途中で閉じないよう置き換え、改行は空白にする。
export function inline(value: string): string {
  return `\`${value.replace(/`/g, "'").replace(/\r?\n|\r/g, " ")}\``;
}

// 期限の行。期限が日時として読めなければ undefined。
export function deadlineLine(expiresAt: string): string | undefined {
  const parsed = Date.parse(expiresAt);
  if (Number.isNaN(parsed)) {
    return undefined;
  }
  const seconds = Math.floor(parsed / 1000);
  return `期限: ${time(seconds, TimestampStyles.RelativeTime)} (${time(seconds, TimestampStyles.LongDateShortTime)})`;
}

// 古い投稿の本文。元の本文の末尾に無効の注記を足す。
export function staleContent(content: string): string {
  const suffix = `\n\n${INVALID_NOTICE}`;
  return truncate(content, CONTENT_LIMIT - suffix.length) + suffix;
}
