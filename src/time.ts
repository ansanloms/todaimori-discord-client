// 日時の文字列を Temporal.Instant にする。読めなければ undefined。
// 読むのは、オフセット (Z や +09:00) を持つ ISO 8601 だけ。オフセットの無い文字列は、どの時刻か決まらないので読めない扱いにする。
export function parseInstant(value: string): Temporal.Instant | undefined {
  try {
    return Temporal.Instant.from(value);
  } catch {
    return undefined;
  }
}
