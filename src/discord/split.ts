import { safeBoundary, truncate } from "./text.ts";

// text の先頭から max 文字以内で、切る位置 (先頭からの長さ) を決める。
// 優先順: 最後の空行の直後、最後の改行の直後、max ちょうど。常に 1 以上を返す。
function findCut(text: string, max: number): number {
  const window = text.slice(0, max);
  const paragraph = window.lastIndexOf("\n\n");
  if (paragraph >= 0) {
    return paragraph + 2;
  }
  const newline = window.lastIndexOf("\n");
  if (newline >= 0) {
    return newline + 1;
  }
  // surrogate pair の間なら 1 つ手前で切る。常に 1 以上を返すため、max が 1 以下ならそのまま返す。
  return max > 1 ? safeBoundary(text, max) : max;
}

// Discord の 1 メッセージの上限に収まるよう text を分ける。長さは UTF-16 code unit で数える。
// コードブロックの途中で切れても、閉じ直しや開き直しはしない。
// 空白だけの断片は結果に入れない。断片の中身は trim しない。
export function splitMessage(text: string, limit = 2000): string[] {
  const pieces: string[] = [];
  let rest = text;

  while (rest.length > 0) {
    const cut = rest.length <= limit ? rest.length : findCut(rest, limit);
    const piece = rest.slice(0, cut);
    if (piece.trim() !== "") {
      pieces.push(piece);
    }
    rest = rest.slice(cut);
  }

  return pieces;
}

// 省略したときに最後の投稿の末尾へ付ける文。
const OMITTED_NOTICE = "\n(出力が長いため以降を省略した。)";

// command の stdout を投稿する分に整える。
// text を splitMessage で分けて先頭 maxPieces 件だけを残す。
// 件数が超えた、または truncated なら、最後の投稿の末尾に省略した旨を付ける。付けても limit を超えない。
export function splitOutput(
  text: string,
  options: { truncated: boolean; maxPieces?: number; limit?: number },
): string[] {
  const maxPieces = options.maxPieces ?? 5;
  const limit = options.limit ?? 2000;
  const pieces = splitMessage(text, limit);
  const omitted = options.truncated || pieces.length > maxPieces;
  const kept = pieces.slice(0, maxPieces);
  if (omitted && kept.length > 0) {
    const last = (kept.pop() as string).trimEnd();
    // 付ける文の分だけ、最後の投稿を縮める。
    const room = Math.max(0, limit - OMITTED_NOTICE.length);
    kept.push(`${truncate(last, room)}${OMITTED_NOTICE}`);
  }
  return kept;
}
