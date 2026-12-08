// STT は聞き取りの信頼度を返さないので、声に近い音から出る定型文は文面の一覧で捨てる。
// 一覧は設定 voices/general.md の stt.boilerplates から来る。
// 一覧には、人が assistant に向かって言うはずのない文だけを入れる。普通の会話で言う文を入れると、本物の発話を捨てる。
// 一覧に完全一致したものだけを対象にし、部分一致では捨てない。
function normalize(text: string): string {
  return text
    .trim()
    .replace(/[。、.!！?？]+$/u, "")
    .replace(/[\s　]+/gu, "");
}

export function isBoilerplate(
  text: string,
  boilerplates: readonly string[],
): boolean {
  const normalized = normalize(text);
  return boilerplates.some((entry) => normalize(entry) === normalized);
}
