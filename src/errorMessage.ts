// 例外の値から、利用者やログへ出す文を取り出す。Error 以外が投げられても文字列にする。
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
