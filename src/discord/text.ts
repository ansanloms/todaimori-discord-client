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
