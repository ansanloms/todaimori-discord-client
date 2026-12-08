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
