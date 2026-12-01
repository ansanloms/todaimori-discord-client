// テスト用。OTLP の JSON の 1 行を読みやすい形に直し、出た行を集めるロガーを作る。
// 本番のコードから import しない。
import { createLogger, type LogLevel, type Logger } from "../logger.ts";

type OtlpValue = {
  stringValue?: string;
  intValue?: number | string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: OtlpValue[] };
  kvlistValue?: { values?: { key: string; value: OtlpValue }[] };
};

type OtlpLogsData = {
  resourceLogs: {
    resource: { attributes: { key: string; value: OtlpValue }[] };
    scopeLogs: {
      scope: { name?: string };
      logRecords: {
        timeUnixNano: string;
        observedTimeUnixNano: string;
        severityNumber: number;
        severityText: string;
        body: OtlpValue;
        attributes?: { key: string; value: OtlpValue }[];
      }[];
    }[];
  }[];
};

export type ParsedLog = {
  severityText: string;
  severityNumber: number;
  body: string;
  // kvlistValue は object、arrayValue は配列に直した、平たい object。
  attributes: Record<string, unknown>;
};

// AnyValue を JS の値に直す。
function fromValue(value: OtlpValue): unknown {
  if (value.stringValue !== undefined) {
    return value.stringValue;
  }
  if (value.intValue !== undefined) {
    return Number(value.intValue);
  }
  if (value.doubleValue !== undefined) {
    return value.doubleValue;
  }
  if (value.boolValue !== undefined) {
    return value.boolValue;
  }
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).map(fromValue);
  }
  if (value.kvlistValue !== undefined) {
    return fromList(value.kvlistValue.values ?? []);
  }
  return undefined;
}

function fromList(list: { key: string; value: OtlpValue }[]) {
  const result: Record<string, unknown> = {};
  for (const { key, value } of list) {
    result[key] = fromValue(value);
  }
  return result;
}

// 1 行を読み、LogRecord 1 件を { severityText, severityNumber, body, attributes } にする。
export function parseLogLine(line: string): ParsedLog {
  const data = JSON.parse(line) as OtlpLogsData;
  const record = data.resourceLogs[0]?.scopeLogs[0]?.logRecords[0];
  if (record === undefined) {
    throw new Error("LogRecord が無い行である。");
  }
  return {
    severityText: record.severityText,
    severityNumber: record.severityNumber,
    body: record.body.stringValue ?? "",
    attributes: fromList(record.attributes ?? []),
  };
}

// 出た行を集めるロガー。logs は呼び出しの時点までに出た記録で、byLevel はその水準だけを返す。
export function collectingLogger(level: LogLevel = "DEBUG"): {
  logger: Logger;
  lines: string[];
  logs: () => ParsedLog[];
  byLevel: (level: LogLevel) => ParsedLog[];
} {
  const lines: string[] = [];
  const logger = createLogger({
    level,
    write: (line) => {
      lines.push(line);
    },
  });
  const logs = () => lines.map(parseLogLine);
  return {
    logger,
    lines,
    logs,
    byLevel: (target) => logs().filter((log) => log.severityText === target),
  };
}
