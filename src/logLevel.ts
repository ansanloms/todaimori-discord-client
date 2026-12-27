// ログレベル。下限として使い、これより低いログレベルは出さない。低い順ではなく重い順に並べる。
export const LOG_LEVELS = ["ERROR", "WARN", "INFO", "DEBUG"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

// level の行が、下限 min で出るか。LOG_LEVELS は重い順なので、並びの位置で比べる。
export function isLevelEnabled(min: LogLevel, level: LogLevel): boolean {
  return LOG_LEVELS.indexOf(level) <= LOG_LEVELS.indexOf(min);
}

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

// ログレベルの下限を環境変数の値から読む。未設定・空文字・空白だけは既定 (INFO) に落とす。
// 大文字と小文字を区別せずに受け付け、内部では大文字に直す。
export function readLogLevel(raw: string | undefined): LogLevel {
  const upper = (raw?.trim() || "INFO").toUpperCase();
  if (!isLogLevel(upper)) {
    throw new Error(
      `環境変数 LOG_LEVEL は ${LOG_LEVELS.join("・")} のいずれかである必要がある。`,
    );
  }
  return upper;
}
