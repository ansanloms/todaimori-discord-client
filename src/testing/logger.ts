// テスト用。本番のコードから import しない。
import type { LogContext, Logger } from "../logging/logging.ts";
import { isLevelEnabled } from "../logLevel.ts";
import type { LogLevel } from "../logLevel.ts";

// 出た行。
export interface LoggedLine {
  level: "debug" | "info" | "warn" | "error";
  msg: string;
  context: Record<string, unknown>;
}

// 出た行を覚える logger。文脈の値は開かずに持つので、Error は Error のまま読める。
// min はログレベルの下限で、既定は DEBUG (全部覚える)。下限より低い行は覚えない。
export function recordingLogger(min: LogLevel = "DEBUG"): Logger & {
  lines: LoggedLine[];
  // level が error の行だけ。
  errors(): LoggedLine[];
  // 指定した level の行だけ。
  linesOf(level: LoggedLine["level"]): LoggedLine[];
} {
  const lines: LoggedLine[] = [];
  const record =
    (level: LoggedLine["level"]) =>
    (msg: string, context: LogContext = {}) => {
      if (isLevelEnabled(min, level.toUpperCase() as LogLevel)) {
        lines.push({
          level,
          msg,
          context: typeof context === "function" ? context() : context,
        });
      }
    };
  return {
    lines,
    errors: () => lines.filter((line) => line.level === "error"),
    linesOf: (level) => lines.filter((line) => line.level === level),
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };
}
