const FENCE = "```";
// コードブロックを閉じるために足す文字列 ("\n" + FENCE) の長さ。
const CLOSE_LENGTH = FENCE.length + 1;

// コードブロックの開閉を追う。開いている間は、開いたときの行 (言語名を含む) を返し、閉じていれば null を返す。
function scanFences(state: string | null, segment: string): string | null {
  let current = state;
  for (const line of segment.split("\n")) {
    if (line.trimStart().startsWith(FENCE)) {
      current = current === null ? line : null;
    }
  }
  return current;
}

// segment の最後の行 (末尾の改行 1 つは除く) の開始位置を返す。
function lastLineStart(segment: string): number {
  const end = segment.endsWith("\n") ? segment.length - 1 : segment.length;
  return end <= 0 ? 0 : segment.lastIndexOf("\n", end - 1) + 1;
}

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
  let cut = max;
  if (cut > 1) {
    const last = text.charCodeAt(cut - 1);
    const next = text.charCodeAt(cut);
    // surrogate pair の間なら 1 つ手前で切る。
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      cut -= 1;
    }
  }
  return cut;
}

// Discord の 1 メッセージの上限に収まるよう text を分ける。長さは UTF-16 code unit で数える。
// コードブロックの途中で切れる場合は、前の断片で閉じ、次の断片で開き直す。
// 結果から除く断片は次の 2 種類に限る。断片の中身は trim しない。
// 1. 元の本文の切れ端が空白だけの断片 (足した開き直しの行や閉じだけの断片を含む)。
// 2. 元の本文の切れ端が開きの行だけで、閉じを足した断片 (次の断片が同じ開きの行で開き直すので、中身は失われない)。
export function splitMessage(text: string, limit = 2000): string[] {
  const pieces: string[] = [];
  let rest = text;
  // 前の断片から持ち越した、開いたままのコードブロックの開始行。
  let carried: string | null = null;

  while (rest.length > 0) {
    // 開き直しの行と閉じる分だけで上限を使い切る場合は、開き直さず前へ進む。
    if (carried !== null && carried.length + 1 + CLOSE_LENGTH >= limit) {
      carried = null;
    }
    const prefix = carried === null ? "" : `${carried}\n`;
    if (prefix.length + rest.length <= limit) {
      if (rest.trim() !== "") {
        pieces.push(prefix + rest);
      }
      break;
    }

    let max = limit - prefix.length;
    let cut = findCut(rest, max);
    let open = scanFences(carried, rest.slice(0, cut));
    if (open !== null && max - CLOSE_LENGTH >= 1) {
      // 閉じる分を引いた範囲で切り直す。
      max -= CLOSE_LENGTH;
      cut = findCut(rest, max);
      open = scanFences(carried, rest.slice(0, cut));
    }
    if (open !== null) {
      // 開きの行の直後で切れて、開いたブロックの中身が空になる場合は、開きの行の手前へ戻す。
      // 戻すと断片が空になる場合は戻さない。
      const segment = rest.slice(0, cut);
      const start = lastLineStart(segment);
      if (start > 0 && segment.slice(start).trimStart().startsWith(FENCE)) {
        cut = start;
        open = scanFences(carried, rest.slice(0, cut));
      }
    }
    const raw = rest.slice(0, cut);
    let body = raw;
    if (open !== null && prefix.length + cut + CLOSE_LENGTH <= limit) {
      body += body.endsWith("\n") ? FENCE : `\n${FENCE}`;
    } else {
      // 閉じる余地が無い場合は、閉じも開き直しもしない。
      open = null;
    }
    // 閉じを足した断片で、切れ端が開きの行だけなら、次の断片が開き直すので出さない。
    // 行の途中で切れた場合と、次の断片で開き直せない場合は、中身が失われるので除かない。
    const reopenedOnly =
      open !== null &&
      carried === null &&
      raw.replace(/\n$/, "") === open &&
      (raw.endsWith("\n") || rest.startsWith("\n", cut)) &&
      open.length + 1 + CLOSE_LENGTH < limit;
    if (raw.trim() !== "" && !reopenedOnly) {
      pieces.push(prefix + body);
    }
    rest = rest.slice(cut);
    carried = open;
  }

  return pieces;
}
