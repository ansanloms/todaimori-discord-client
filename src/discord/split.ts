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
