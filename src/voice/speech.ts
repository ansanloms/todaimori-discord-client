// 読み上げる文の下ごしらえ。markdown の記号と URL・コードブロックを落とし、文末で区切る。
export function splitForSpeech(text: string): string[] {
  const plain = text
    // 閉じていないコードブロックは末尾まで落とす。
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+)?/gm, "")
    .replace(/[*_`]/g, "");

  const sentences: string[] = [];
  for (const line of plain.split(/\r?\n|\r/)) {
    for (const match of line.matchAll(
      /[^。！？!?]*[。！？!?]+|[^。！？!?]+$/g,
    )) {
      const sentence = match[0].trim();
      if (sentence !== "") {
        sentences.push(sentence);
      }
    }
  }
  return sentences;
}

export type SentenceBuffer = {
  // 断片を足し、文が完成していればその文を返す。切れ目が無ければ空を返す。
  push(text: string): string[];
  // 溜めている残りを文にして返し、空にする。
  flush(): string[];
};

// 断片から、文が完成するたびにその文を取り出す。切れ目は全角の「。！？」と改行の直後に限る。
// 半角の `!` `?` は URL の途中にありうるので、溜めている間は切れ目にしない。
export function createSentenceBuffer(): SentenceBuffer {
  let pending = "";
  return {
    push: (text) => {
      pending += text;
      const match = /[。！？\n][^。！？\n]*$/.exec(pending);
      if (match === null) {
        return [];
      }
      const cut = match.index + 1;
      const head = pending.slice(0, cut);
      // コードブロックが閉じていなければ、閉じるまで待つ。
      if ((head.match(/```/g)?.length ?? 0) % 2 === 1) {
        return [];
      }
      pending = pending.slice(cut);
      return splitForSpeech(head);
    },
    flush: () => {
      const rest = pending;
      pending = "";
      return splitForSpeech(rest);
    },
  };
}
