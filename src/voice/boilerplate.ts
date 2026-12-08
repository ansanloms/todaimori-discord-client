// STT は聞き取りの信頼度を返さないので、声に近い音から出る定型文は文面の一覧で捨てる。
// 一覧には、人が assistant に向かって言うはずのない文だけを入れる。普通の会話で言う文は、本物の発話を捨てるので入れない。
// 一覧に完全一致したものだけを対象にし、部分一致では捨てない。
const BOILERPLATES: ReadonlySet<string> = new Set([
  "ご視聴ありがとうございました",
  "ご視聴ありがとうございます",
  "ご清聴ありがとうございました",
  "チャンネル登録お願いします",
  "チャンネル登録よろしくお願いします",
  "最後までご視聴いただきありがとうございます",
  "最後までご視聴ありがとうございました",
  "次回もお楽しみに",
  "字幕視聴ありがとうございました",
]);

export function isBoilerplate(text: string): boolean {
  const normalized = text
    .trim()
    .replace(/[。、.!！?？]+$/u, "")
    .replace(/[\s　]+/gu, "");
  return BOILERPLATES.has(normalized);
}
