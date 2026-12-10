// OTLP の JSON (OpenTelemetry の file exporter の形式) を出すロガー。1 行に LogsData 1 つ、その中に LogRecord 1 件を出す。
// 1 行の形と exception.* の載せ方は server の Issue #162 (https://github.com/ansanloms/todaimori-server/issues/162、閉じている) に従う。
// client の属性の名前の正本は、下の LogAttributes である。
// 名前の規則: OpenTelemetry の semantic conventions に、意味がそのまま合う Stable の名前が在れば、それを使う (http.response.status_code・url.full・exception.*)。無いものは todaimori. を接頭辞にする。Discord 由来は todaimori.discord.*。小文字で、. で名前空間を分け、複数語は snake_case にする。件数は _count、ミリ秒は _ms で終える。
// 実装は server の src/logging/logging.ts と同じ作りにしている。出力の形が揃わなくなるので、片方だけ変えない。
// server と意図して違う点が 3 つある。
// - todaimori.exception.properties には、許可した名前 (code・status・errno・syscall・method) の string か有限の number だけを載せる。
//   discord.js の DiscordAPIError のように、要求の body や URL (interaction の token を含む) を property に持つ例外が在り、本文を DEBUG 以外に出さない規約に反するため。
// - Error でない値 (cause・errors の要素・err・段数や個数の上限を超えた分) は、中身を開かず String(value) にする。object が持つ header や body を出さないため。
// - 直列化・emit・初期化が失敗したら、行を捨てずに、失敗の理由 (todaimori.log.failure_message) だけを持つ ERROR の行を代わりに出す。旧実装が logError の行を出していた性質を保つため。
//
// 注意: @opentelemetry/otlp-transformer は README に internal use only・experimental と明記されている。0.x の更新で壊れうる。
// JS には、OTLP の JSON を stdout へ出す公式の exporter がまだ無い (open-telemetry/opentelemetry-js#7228 が追加を提案している)。
// 出たら、それに置き換える。出力の形は logger.test.ts で検査している。
//
// 規約: 発言の本文のように機微になりうる項目 (todaimori.message.text・todaimori.conversation.system_prompt・承認の入力 todaimori.approval.input・拒否の理由 todaimori.approval.comment・質問の答え todaimori.question.answers・断る理由 todaimori.question.comment) は、logger.debug にだけ渡す。
// ほかの水準には、本文そのものではなく長さ (todaimori.message.text_length 等) を渡す。
// 例外として、Discord の通知に出す原因の文は、原因を追うために error にも載せる。通知に出すのは、server の failure の detail (人が読む文)、PUT・POST の失敗応答から読んだ文 (statusReason)、例外の文 (errorReason。cause の code か文を括弧で添える)。
// ロガーは属性の名前を見ないので、この規約は呼び出し側が守る。
// bot token と環境変数の値そのものは、どの水準にも載せない。

import { JsonLogsSerializer } from "@opentelemetry/otlp-transformer";
import {
  detectResources,
  resourceFromAttributes,
  serviceNameEnvDetector,
} from "@opentelemetry/resources";
import {
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import type { LogRecordExporter } from "@opentelemetry/sdk-logs";

export const LOG_LEVELS = ["ERROR", "WARN", "INFO", "DEBUG"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

// 水準ごとの OTLP の severityNumber。severityText は水準の名前をそのまま使う。
const SEVERITY_NUMBERS: Record<LogLevel, number> = {
  ERROR: 17,
  WARN: 13,
  INFO: 9,
  DEBUG: 5,
};

// 属性の名前の正本。client が使う名前をここに並べ、ここに無い名前は型検査で弾く。
// 名前の規則 (semantic conventions の Stable の名前を使う例外を含む) は冒頭のコメントに従う。属性を足すときは、ここに足す。
// 値が null の属性は載せない (ギルドの無い発言の guildId のように、null になりうるものだけ型で許す)。
export type LogAttributes = {
  "todaimori.conversation.id"?: string;
  "todaimori.approval.id"?: string;
  // DEBUG に限る。
  "todaimori.approval.input"?: string;
  // DEBUG に限る。
  "todaimori.approval.comment"?: string;
  "todaimori.approval.tool_name"?: string;
  "todaimori.approval.answer"?: string;
  // 期限。サーバが付けた日時の文字列のまま載せる。
  "todaimori.approval.expires_at"?: string;
  "todaimori.question.id"?: string;
  // 期限。サーバが付けた日時の文字列のまま載せる。
  "todaimori.question.expires_at"?: string;
  // 問いの個数。
  "todaimori.question.item_count"?: number;
  // 答えの種別。reply・decline。
  "todaimori.question.answer"?: string;
  // 答えの中身の JSON 文字列。DEBUG に限る。
  "todaimori.question.answers"?: string;
  // 断った理由。DEBUG に限る。
  "todaimori.question.comment"?: string;
  "todaimori.conversation.route"?: string;
  // 解決した trigger。all・mention。
  "todaimori.conversation.trigger"?: "all" | "mention";
  // 使った設定。general (個別ファイルが無い)・individual (個別ファイルが在る)。
  "todaimori.conversation.settings_source"?: "general" | "individual";
  // DEBUG に限る。
  "todaimori.conversation.system_prompt"?: string;
  "http.response.status_code"?: number;
  "url.full"?: string;
  "todaimori.discord.message.id"?: string;
  "todaimori.discord.channel.id"?: string;
  // 発言の場所の種別。channel・thread。
  "todaimori.discord.channel.kind"?: "channel" | "thread";
  // thread の親の channel の ID。親が在るときだけ載せる。
  "todaimori.discord.channel.parent_id"?: string;
  // bot への mention の種別。user (bot 本体への mention。@ON の reply と、ロールも在る場合を含む)・role (bot 自身のロール)・none。
  "todaimori.discord.message.mention_kind"?: "user" | "role" | "none";
  "todaimori.discord.guild.id"?: string | null;
  "todaimori.discord.user.id"?: string;
  "todaimori.discord.user.tag"?: string;
  "todaimori.discord.shard.id"?: number;
  "todaimori.discord.gateway.close_code"?: number;
  "todaimori.discord.interaction.type"?: string;
  "todaimori.discord.command.subcommand"?: string;
  "todaimori.discord.attachment.sent_count"?: number;
  "todaimori.discord.attachment.dropped_count"?: number;
  "todaimori.discord.attachment.content_type"?: string | null;
  "todaimori.discord.attachment.size"?: number;
  "todaimori.discord.attachment.drop_reason"?: string;
  "todaimori.discord.post.piece_count"?: number;
  "todaimori.discord.post.skipped_count"?: number;
  "todaimori.discord.post.pending_count"?: number;
  "todaimori.discord.channel.resolution"?: string;
  "todaimori.discord.typing.max_duration_ms"?: number;
  "todaimori.discord.typing.conversation_count"?: number;
  // 発話 1 回に受信できた (復号できた) パケットの数。0 は、届いたが復号できなかった発話を表す。
  "todaimori.voice.packet_count"?: number;
  "todaimori.voice.error_count"?: number;
  "todaimori.voice.speaking_ms"?: number;
  // STT の応答にかかった時間。
  "todaimori.voice.stt_ms"?: number;
  // 聞き取った文の文字数。
  "todaimori.voice.text_length"?: number;
  // STT の応答の duration (ミリ秒)。
  "todaimori.voice.duration_ms"?: number;
  // STT の segments の end の最大値 (ミリ秒)。
  "todaimori.voice.segment_end_ms"?: number;
  // STT の segments の avg_logprob の最小値。
  "todaimori.voice.avg_logprob"?: number;
  // 読み上げる文の数。
  "todaimori.voice.sentence_count"?: number;
  // DEBUG に限る。
  "todaimori.voice.dave_message"?: string;
  "todaimori.voice.dependency_report"?: string;
  "todaimori.authorization.denial_reason"?: string;
  "todaimori.subscription.retry_reason"?: string;
  "todaimori.subscription.retry_delay_ms"?: number;
  "todaimori.event.type"?: string;
  "todaimori.event.handler"?: string;
  "todaimori.event.data_length"?: number;
  "todaimori.failure.type"?: string;
  "todaimori.failure.title"?: string;
  "todaimori.failure.status"?: number;
  "todaimori.failure.detail"?: string;
  "todaimori.warning.message"?: string;
  // DEBUG に限る。
  "todaimori.message.text"?: string;
  "todaimori.message.text_length"?: number;
  "todaimori.settings.channel_count"?: number;
  "todaimori.settings.thread_count"?: number;
  "todaimori.settings.scheduler_count"?: number;
  "todaimori.settings.task_count"?: number;
  "todaimori.settings.external_count"?: number;
  "todaimori.task.name"?: string;
  "todaimori.scheduler.id"?: string;
  "todaimori.scheduler.trigger"?: string;
  // 真偽は "true" か "false" の文字列で渡す。
  "todaimori.scheduler.once"?: string;
  "todaimori.scheduler.local_once"?: string;
  "file.path"?: string;
  "todaimori.scheduler.sync.registered_count"?: number;
  "todaimori.scheduler.sync.removed_count"?: number;
  "todaimori.scheduler.sync.error_count"?: number;
  "todaimori.external.sync.put_count"?: number;
  "todaimori.external.sync.error_count"?: number;
  "todaimori.error.message"?: string;
  // 例外を渡す口。exception.* と todaimori.exception.* の属性に開く。
  err?: unknown;
};

export type Logger = {
  error(body: string, attributes?: LogAttributes): void;
  warn(body: string, attributes?: LogAttributes): void;
  info(body: string, attributes?: LogAttributes): void;
  debug(body: string, attributes?: LogAttributes): void;
};

export type LoggerOptions = {
  level: LogLevel;
  // 1 行を受け取る出力先。行末の改行は含まない。省いた場合は標準出力に書く。
  write?: (line: string) => void;
  // 時刻の取得。テストで固定するための差し替え口。
  now?: () => Temporal.Instant;
};

// service.name の既定。環境変数 OTEL_SERVICE_NAME があればそちらを使う。scope の名前にも使う。
const SERVICE_NAME = "todaimori-discord-client";

// Error の cause を開く段数の上限。それより先の Error は文字列にする。
const MAX_CAUSE_DEPTH = 5;

// AggregateError の errors を開く個数の上限。超えた分は個数だけを文字列で残す。
const MAX_AGGREGATED_ERRORS = 10;

// 文字列 1 つごとの長さの上限。切るのは後ろ側で、原因に近い先頭が残る。
const MAX_STRING_LENGTH = 10_000;

// todaimori.exception.properties に載せる property の名前。
// 要求の body・header・URL (interaction の token を含む) を property に持つ例外 (discord.js の DiscordAPIError 等) が在る。
// 機微な値を DEBUG 以外に出さない規約を守るため、名前を許可した property だけを載せる。値は string か有限の number のときだけ。
const EXCEPTION_PROPERTY_NAMES = [
  "code",
  "status",
  "errno",
  "syscall",
  "method",
] as const;

// 代わりの行が持つ、失敗の理由の属性の名前。呼び出し側が渡す属性ではないので LogAttributes には無い。
const FAILURE_MESSAGE_KEY = "todaimori.log.failure_message";

// 属性の値。OTLP の AnyValue のうち、ここで使う形 (文字列・数値・配列・map)。
type Primitive = string | number;
type Value = Primitive | Value[] | { [key: string]: Value };

// max 文字を超えたら切り、切った文字数を末尾に付ける。
function truncate(value: string, max: number): string {
  return value.length > max
    ? `${value.slice(0, max)}... ${value.length - max} more characters`
    : value;
}

// 値を中身を開かずに文字列にする。投げない。String(value) が投げる値 (toString が投げる object 等) は固定の文字列にする。
function safeString(value: unknown): string {
  try {
    return truncate(String(value), MAX_STRING_LENGTH);
  } catch {
    return "[文字列にできない値]";
  }
}

// 属性の値 1 つを写す。undefined と null は属性にしない (undefined を返す)。
// 数値はそのまま。ただし NaN・Infinity と、安全な整数の範囲を超える整数は、JSON で読めない値になるので文字列にする。
// それ以外 (LogAttributes の型では渡せない値) は、中身を開かず文字列にする。
function simple(value: unknown): Primitive | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
      ? value
      : String(value);
  }
  return safeString(value);
}

// source[key] を読んで simple にする。読み取りが投げたら、その値だけを置き換えの文字列にする。
function read(source: object, key: string): Primitive | undefined {
  try {
    return simple((source as Record<string, unknown>)[key]);
  } catch (err) {
    return `[読めない値: ${safeString(err)}]`;
  }
}

// 許可した名前の property の map。string か有限の number のときだけ載せる。載せるものが無ければ undefined (属性を出さない)。
function properties(err: Error): Record<string, Value> | undefined {
  const result: Record<string, Value> = {};
  let count = 0;
  for (const key of EXCEPTION_PROPERTY_NAMES) {
    try {
      const value: unknown = (err as unknown as Record<string, unknown>)[key];
      if (typeof value === "string") {
        result[key] = truncate(value, MAX_STRING_LENGTH);
        count += 1;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = value;
        count += 1;
      }
    } catch {
      // 読めない property は載せない。
    }
  }
  return count > 0 ? result : undefined;
}

// Error を type・message・stacktrace・properties・cause・errors を持つ map にする。
// depth は err が cause の何段目か (属性に直接在る Error は 0)。
function errorParts(err: Error, depth: number): Record<string, Value> {
  const result: Record<string, Value> = {};
  const type = read(err, "name");
  const message = read(err, "message");
  const stacktrace = read(err, "stack");
  if (type !== undefined) {
    result.type = type;
  }
  if (message !== undefined) {
    result.message = message;
  }
  if (stacktrace !== undefined) {
    result.stacktrace = stacktrace;
  }
  const props = properties(err);
  if (props !== undefined) {
    result.properties = props;
  }
  const cause = causeOf(err, depth);
  if (cause !== undefined) {
    result.cause = cause;
  }
  if (err instanceof AggregateError) {
    const errors = aggregated(err, depth);
    if (errors !== undefined) {
      result.errors = errors;
    }
  }
  return result;
}

// 値が Error で段数の内なら開き、それ以外 (Error でない値と、段数を超えた Error) は中身を開かず文字列にする。
// Error でない値は、header や body を持ちうるので開かない。
function open(value: unknown, depth: number): Value {
  return value instanceof Error && depth < MAX_CAUSE_DEPTH
    ? errorParts(value, depth + 1)
    : safeString(value);
}

// err の cause。cause が無い、または undefined なら undefined (属性を出さない)。null は文字列 "null" で残す。
function causeOf(err: Error, depth: number): Value | undefined {
  try {
    if (!("cause" in err)) {
      return undefined;
    }
    const cause = err.cause;
    return cause === undefined ? undefined : open(cause, depth);
  } catch (thrown) {
    return `[読めない値: ${safeString(thrown)}]`;
  }
}

// AggregateError の errors。要素が Error なら開き、MAX_AGGREGATED_ERRORS 個まで。
// errors の undefined の要素は、配列の位置を保つために文字列で残す。
function aggregated(err: AggregateError, depth: number): Value | undefined {
  try {
    const { errors } = err;
    if (!Array.isArray(errors)) {
      return safeString(errors);
    }
    const items: Value[] = errors
      .slice(0, MAX_AGGREGATED_ERRORS)
      .map((item: unknown) => open(item, depth));
    if (errors.length > MAX_AGGREGATED_ERRORS) {
      items.push(`... ${errors.length - MAX_AGGREGATED_ERRORS} more errors`);
    }
    return items;
  } catch (thrown) {
    return `[読めない値: ${safeString(thrown)}]`;
  }
}

// err から作る属性の名前。attributes に同じ名前の key が在っても、err の側が勝つ。
const EXCEPTION_KEYS = [
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "todaimori.exception.properties",
  "todaimori.exception.cause",
  "todaimori.exception.errors",
] as const;

// err の値を exception.* と todaimori.exception.* の属性にする。
// Error でない値は、中身を開かず常に文字列にして exception.message に入れる (undefined と null も "undefined"・"null")。
function exceptionAttributes(value: unknown): Record<string, Value> {
  const result: Record<string, Value> = {};
  if (value instanceof Error) {
    const parts = errorParts(value, 0);
    const mapping = [
      parts.type,
      parts.message,
      parts.stacktrace,
      parts.properties,
      parts.cause,
      parts.errors,
    ];
    EXCEPTION_KEYS.forEach((name, index) => {
      const part = mapping[index];
      if (part !== undefined) {
        result[name] = part;
      }
    });
  } else {
    result["exception.message"] = safeString(value);
  }
  return result;
}

// 呼び出し側の attributes を、SDK に渡す属性の map にする。投げない。
// exception.* と todaimori.exception.* に開くのは、key が err の値だけ。err という key が在れば、値が undefined でも exception.message を出す。
// err の属性は、attributes の exception.* と todaimori.exception.* の key に勝つ。
function attributesOf(
  attributes: LogAttributes | undefined,
): Record<string, Value> {
  const result: Record<string, Value> = {};
  if (attributes === undefined) {
    return result;
  }
  const source = attributes as Record<string, unknown>;
  let keys: string[] = [];
  try {
    keys = Object.keys(source);
  } catch {
    // key を列挙できなければ、属性無しにする。
  }
  let exception: Record<string, Value> | undefined;
  for (const key of keys) {
    try {
      const value = source[key];
      if (key === "err") {
        exception = exceptionAttributes(value);
      } else {
        const simpleValue = simple(value);
        if (simpleValue !== undefined) {
          result[key] = simpleValue;
        }
      }
    } catch (thrown) {
      const replaced = `[読めない値: ${safeString(thrown)}]`;
      if (key === "err") {
        exception = { "exception.message": replaced };
      } else {
        result[key] = replaced;
      }
    }
  }
  if (exception === undefined) {
    return result;
  }
  for (const name of EXCEPTION_KEYS) {
    delete result[name];
  }
  return Object.assign(result, exception);
}

// SDK の HrTime ([秒, ナノ秒]) を、10 進の文字列のナノ秒にする。
function nanosOf(hrTime: [number, number]): string {
  return (BigInt(hrTime[0]) * 1_000_000_000n + BigInt(hrTime[1])).toString();
}

// Temporal.Instant を SDK の HrTime ([秒, ナノ秒]) にする。epochNanoseconds は BigInt。
function hrTimeOf(time: Temporal.Instant): [number, number] {
  const nanos = time.epochNanoseconds;
  const seconds = nanos / 1_000_000_000n;
  return [Number(seconds), Number(nanos - seconds * 1_000_000_000n)];
}

// 直列化などに失敗したときの代わりの行。body は文字列でなくても、safeString で文字列にして (長さの上限も掛かる) 載せる。SDK を通さず、Issue #162 の形の最小の行を手で組む。
// 水準は常に ERROR。元の属性は、失敗の原因になった値を出さないために載せず、失敗の理由だけを載せる。
function fallbackLine(
  serviceName: string,
  body: unknown,
  timeUnixNano: string,
  failure: unknown,
): string {
  return JSON.stringify({
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: serviceName } },
          ],
          droppedAttributesCount: 0,
        },
        scopeLogs: [
          {
            scope: { name: SERVICE_NAME },
            logRecords: [
              {
                timeUnixNano,
                observedTimeUnixNano: timeUnixNano,
                severityNumber: SEVERITY_NUMBERS.ERROR,
                severityText: "ERROR",
                body: { stringValue: safeString(body) },
                attributes: [
                  {
                    key: FAILURE_MESSAGE_KEY,
                    value: {
                      stringValue:
                        failure instanceof Error
                          ? safeString(failure.message)
                          : safeString(failure),
                    },
                  },
                ],
                droppedAttributesCount: 0,
              },
            ],
          },
        ],
      },
    ],
  });
}

const decoder = new TextDecoder();

// 1 件ずつ OTLP の JSON にして、write へ渡す exporter。
// 1 回の export に記録が複数来ても、1 行に 1 件になるように 1 件ずつ serialize する。
// 直列化が失敗したら (投げた場合と、結果が空だった場合)、その 1 件の代わりに fallbackLine の行を書く。write の失敗は握りつぶし、SDK へは成功を返す。出力の失敗を、出力する先が無い。
function createExporter(
  write: (line: string) => void,
  serviceName: string,
): LogRecordExporter {
  return {
    export(logs, resultCallback) {
      for (const log of logs) {
        let line: string | undefined;
        try {
          const bytes = JsonLogsSerializer.serializeRequest([log]);
          if (bytes === undefined) {
            throw new Error("直列化の結果が空だった。");
          }
          line = decoder.decode(bytes);
        } catch (failure) {
          try {
            line = fallbackLine(
              serviceName,
              log.body,
              nanosOf(log.hrTime),
              failure,
            );
          } catch {
            line = undefined;
          }
        }
        if (line !== undefined) {
          try {
            write(line);
          } catch {
            // この 1 件だけ捨てる。
          }
        }
      }
      // ExportResultCode.SUCCESS は 0。
      resultCallback({ code: 0 });
    },
    shutdown: () => Promise.resolve(),
    forceFlush: () => Promise.resolve(),
  };
}

// service.name の resource。OTEL_SERVICE_NAME が在ればそれ、無ければ SERVICE_NAME。
// resource の merge は引数側が勝つ。LoggerProvider に resource を渡さないと、SDK は OTEL_SERVICE_NAME を読まない。
function createResource() {
  const base = resourceFromAttributes({ "service.name": SERVICE_NAME });
  try {
    return base.merge(detectResources({ detectors: [serviceNameEnvDetector] }));
  } catch {
    return base;
  }
}

// 時刻。now が投げたら undefined にして、SDK に現在時刻を取らせる。
function timeOf(now: () => Temporal.Instant): Temporal.Instant | undefined {
  try {
    return now();
  } catch {
    return undefined;
  }
}

let stdoutErrorHandled = false;

// 標準出力の読み手が閉じる (EPIPE) と、process.stdout が非同期に error を出す。
// 受ける listener が無いと未処理の error でプロセスが落ちるので、握って捨てる。
// try/catch では捕まえられない。SDK を通しても、この対処は要る。登録はプロセスで 1 回だけにする。
function ignoreStdoutError(): void {
  if (stdoutErrorHandled) {
    return;
  }
  stdoutErrorHandled = true;
  process.stdout.on("error", () => {});
}

// ロガーは例外を投げない。SDK・serializer・write・now・属性の読み取りが同期に投げた失敗は、ここで握りつぶす。
// 直列化・emit・初期化が失敗したときは、代わりの行 (fallbackLine) を出す。
// SimpleLogRecordProcessor は emit の中で同期に export を呼ぶので、process がすぐ終わっても行は出ている。flush は要らない。
export function createLogger(options: LoggerOptions): Logger {
  const threshold = LOG_LEVELS.indexOf(options.level);
  if (options.write === undefined) {
    ignoreStdoutError();
  }
  const write =
    options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => Temporal.Now.instant());

  // resource か LoggerProvider を作れなければ、ロガーは壊れた状態で、以後の全部の呼び出しで代わりの行を出す。
  let sdkLogger: ReturnType<LoggerProvider["getLogger"]> | undefined;
  let serviceName = SERVICE_NAME;
  let setupFailure: unknown;
  try {
    const resource = createResource();
    const name: unknown = resource.attributes["service.name"];
    if (typeof name === "string") {
      serviceName = name;
    }
    const provider = new LoggerProvider({
      resource,
      processors: [
        new SimpleLogRecordProcessor({
          exporter: createExporter(write, serviceName),
        }),
      ],
    });
    sdkLogger = provider.getLogger(SERVICE_NAME);
  } catch (failure) {
    setupFailure = failure;
  }

  // SDK を通さずに代わりの行を書く。write も投げたら黙る。
  const writeFallback = (
    body: unknown,
    time: Temporal.Instant | undefined,
    failure: unknown,
  ) => {
    try {
      let nanoseconds: bigint;
      try {
        nanoseconds = (time ?? Temporal.Now.instant()).epochNanoseconds;
      } catch {
        // 渡された時刻が読めないときは、現在の時刻で代える。
        nanoseconds = Temporal.Now.instant().epochNanoseconds;
      }
      write(fallbackLine(serviceName, body, nanoseconds.toString(), failure));
    } catch {
      // 出力の失敗を、出力する先が無い。
    }
  };

  const emit = (level: LogLevel, body: string, attributes?: LogAttributes) => {
    // 下限より低い水準は、SDK に渡す前に捨てる。
    if (LOG_LEVELS.indexOf(level) > threshold) {
      return;
    }
    const time = timeOf(now);
    if (sdkLogger === undefined) {
      writeFallback(body, time, setupFailure);
      return;
    }
    try {
      // SDK の timestamp は Temporal を受けないので、HrTime ([秒, ナノ秒]) にして渡す。
      const hrTime = time === undefined ? undefined : hrTimeOf(time);
      sdkLogger.emit({
        severityNumber: SEVERITY_NUMBERS[level],
        severityText: level,
        body,
        attributes: attributesOf(attributes),
        ...(time === undefined
          ? {}
          : { timestamp: hrTime, observedTimestamp: hrTime }),
      });
    } catch (failure) {
      writeFallback(body, time, failure);
    }
  };

  return {
    error: (body, attributes) => emit("ERROR", body, attributes),
    warn: (body, attributes) => emit("WARN", body, attributes),
    info: (body, attributes) => emit("INFO", body, attributes),
    debug: (body, attributes) => emit("DEBUG", body, attributes),
  };
}
