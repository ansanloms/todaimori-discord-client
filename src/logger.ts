// JSON の 1 行を出すロガー。依存は持たない。
//
// 規約: 発言の本文のように機微になりうる項目は、logger.debug にだけ渡す。
// ほかの水準には、本文そのものではなく長さ (textLength 等) を渡す。
// 例外として、server の failure の detail は人が読む文で、原因を追うために error に載せる。
// ロガーは項目の名前を見ないので、この規約は呼び出し側が守る。
// bot token と環境変数の値そのものは、どの水準にも載せない。

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LogFields = Record<string, unknown>;
export type Logger = {
  error(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  debug(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
};
export type LoggerOptions = {
  level: LogLevel;
  // 1 行を受け取る出力先。行末の改行は含まない。省いた場合は標準出力に書く。
  write?: (line: string) => void;
  // 時刻の取得。テストで固定するための差し替え口。
  now?: () => Date;
};

const RESERVED_KEYS = ["time", "level", "msg"];

// cause を取り出す深さの上限。最上位の例外を 0 と数える。循環もここで止まる。
const MAX_CAUSE_DEPTH = 3;

// Error から取り出す項目を絞る。要求の body・header を巻き込まないため。
// cause は Error のときだけ、同じ項目で MAX_CAUSE_DEPTH まで入れる。
function serializeError(error: Error, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: error.stack,
  };
  const extra = error as Error & { code?: unknown; status?: unknown };
  for (const key of ["code", "status"] as const) {
    const value = extra[key];
    if (typeof value === "string" || typeof value === "number") {
      out[key] = value;
    }
  }
  if (error.cause instanceof Error && depth < MAX_CAUSE_DEPTH) {
    out.cause = serializeError(error.cause, depth + 1);
  }
  return out;
}

// 最上位の項目だけを見る。入れ子の中は変換しない。
function serializeFields(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value instanceof Error) {
      out[key] = serializeError(value);
    } else if (key === "err") {
      out[key] = { message: String(value) };
    } else {
      out[key] = value;
    }
  }
  return out;
}

let stdoutErrorHandled = false;

// 標準出力の読み手が閉じる (EPIPE) と、process.stdout が非同期に error を出す。
// 受ける listener が無いと未処理の error でプロセスが落ちるので、握って捨てる。
// try/catch では捕まえられない。登録はプロセスで 1 回だけにする。
function ignoreStdoutError(): void {
  if (stdoutErrorHandled) {
    return;
  }
  stdoutErrorHandled = true;
  process.stdout.on("error", () => {});
}

export function createLogger(options: LoggerOptions): Logger {
  const threshold = LOG_LEVELS.indexOf(options.level);
  if (options.write === undefined) {
    ignoreStdoutError();
  }
  const write =
    options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  const build = (bound: LogFields): Logger => {
    const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
      if (LOG_LEVELS.indexOf(level) > threshold) {
        return;
      }
      const head = { time: now().toISOString(), level, msg };
      try {
        const merged = serializeFields({ ...bound, ...fields });
        for (const key of RESERVED_KEYS) {
          delete merged[key];
        }
        write(JSON.stringify({ ...head, ...merged }));
      } catch (error) {
        // ロガーは例外を投げない。項目が直列化できないときは、失敗の理由だけを載せる。
        try {
          write(
            JSON.stringify({
              ...head,
              logError: error instanceof Error ? error.message : String(error),
            }),
          );
        } catch {
          // 出力先そのものが失敗した場合は、これ以上できない。
        }
      }
    };

    return {
      error: (msg, fields) => emit("error", msg, fields),
      warn: (msg, fields) => emit("warn", msg, fields),
      info: (msg, fields) => emit("info", msg, fields),
      debug: (msg, fields) => emit("debug", msg, fields),
      child: (fields) => build({ ...bound, ...fields }),
    };
  };

  return build({});
}
