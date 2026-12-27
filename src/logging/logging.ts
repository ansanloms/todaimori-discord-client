// OTLP の JSON (OpenTelemetry の file exporter の形式) を出すロガー。1 行に LogsData 1 つ、その中に LogRecord 1 件を出す。
// 1 行の形式と exception.* の載せ方は server の Issue #162 (https://github.com/ansanloms/todaimori-server/issues/162、閉じている) に従う。
// client の属性の名前の正本は、下の LogAttributes である。
// 名前の規則: OpenTelemetry の semantic conventions に、意味がそのまま合う Stable の名前が在れば、それを使う (http.response.status_code・url.full・exception.*)。無いものは todaimori. を接頭辞にする。Discord 由来は todaimori.discord.*。小文字で、. で名前空間を分け、複数語は snake_case にする。件数は _count、ミリ秒は _ms で終える。
// 実装は server の src/logging/logging.ts と同じにしている。出力が揃わなくなるので、片方だけ変えない。
//
// 注意: @opentelemetry/otlp-transformer は README に internal use only・experimental と明記されている。0.x の更新で壊れうる。
// JS には、OTLP の JSON を stdout へ出す公式の exporter がまだ無い (open-telemetry/opentelemetry-js#7228 が追加を提案している)。
// 出たら、それに置き換える。出力は logging.test.ts で検査している。
//
// 規約: 発言の本文のように機微になりうる項目 (todaimori.message.text・todaimori.conversation.system_prompt・承認の入力 todaimori.approval.input・拒否の理由 todaimori.approval.comment・質問の答え todaimori.question.answers・断る理由 todaimori.question.comment) は、logger.debug にだけ渡す。
// ほかのログレベルには、本文そのものではなく長さ (todaimori.message.text_length 等) を渡す。
// 例外として、Discord の通知に出す原因の文は、原因を追うために error にも載せる。通知に出すのは、server の failure の detail (人が読む文)、PUT・POST の失敗応答から読んだ文 (statusReason)、例外の文 (errorReason。cause の code か文を括弧で添える。Bun の fetch の失敗で code が errno の形なら、例外の文の代わりに `fetch failed (code)`)。
// ロガーは属性の名前を見ないので、この規約は呼び出し側が守る。
// bot token と環境変数の値そのものは、どのログレベルにも載せない。

import { inspect } from "node:util";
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
import { isLevelEnabled } from "../logLevel.ts";
import type { LogLevel } from "../logLevel.ts";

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
  "todaimori.error.message"?: string;
  // 例外。exception.* と todaimori.exception.* の属性に開く。
  err?: unknown;
};

// context を返す関数は、そのログレベルが出るときだけ呼ぶ。値の組み立て (JSON.stringify など) が重いとき、出ないログレベルでは組み立てないために使う。
export type LogContext = LogAttributes | (() => LogAttributes);
export interface Logger {
  debug(msg: string, context?: LogContext): void;
  info(msg: string, context?: LogContext): void;
  warn(msg: string, context?: LogContext): void;
  error(msg: string, context?: LogContext): void;
}

// 書き込み先。process.stdout が当てはまる。
// on は stream の error event の listener を登録する。pipe の読み手が居なくなったときの EPIPE は、write の呼び出しが返った後に error event として届く。
interface Output {
  write(text: string): unknown;
  on?(event: "error", listener: (err: unknown) => void): unknown;
}

// service.name の既定。環境変数 OTEL_SERVICE_NAME があればそちらを使う。scope の名前にも使う。
const DEFAULT_SERVICE_NAME = "todaimori-discord-client";

// ログレベルごとの OTLP の severityNumber。severityText はログレベルの名前をそのまま使う。
const SEVERITY_NUMBERS: Record<LogLevel, number> = {
  ERROR: 17,
  WARN: 13,
  INFO: 9,
  DEBUG: 5,
};

// Error の cause を開く段数の上限。連鎖が長くても、開くのはこの段数までで、それより先の Error は String にする。
const MAX_CAUSE_DEPTH = 5;

// AggregateError の errors を開く個数の上限。超えた分は個数だけを文字列で残す。
const MAX_AGGREGATED_ERRORS = 10;

// util.inspect に渡す上限。
// 深さ 3: 文脈の値の中の object を 3 段まで見せる (それより先は [Object])。
// 配列・Set・Map・Buffer・型付き配列の要素は 20 個まで (残りは「... n more items」)。
// 文字列は 500 文字まで (残りは「... n more characters」)。
// breakLength を無限にして 1 行に収める。
const INSPECT_OPTIONS = {
  depth: 3,
  maxArrayLength: 20,
  maxStringLength: 500,
  breakLength: Infinity,
  compact: true,
  getters: false,
} as const;

// util.inspect の結果の長さの上限。
// util.inspect は key の多い object の key を数えず、10 万 key で 1.4 MB の文字列を返す。要素数の option が効かない入力の出力を、ここで切る。
// 通常の文脈 (id と Error 数個) は数百文字なので、4000 文字は通常の出力を削らない。
const MAX_TEXT_LENGTH = 4000;

// 文字列 (文脈の文字列、Error の name・message・stack・許可した property の文字列、cause の文字列、bigint を文字列にしたもの) 1 つごとの長さの上限。
// 通常の stack は十数 frame で 1〜2 千文字なので、10000 文字は削らない。
// SDK が claude の stderr を丸ごと含む数 MB の message で失敗しても、その文字列は 10000 文字で切れる。
// 上限は文字列 1 つごとに掛かり、行全体の長さは縛らない。
// message と stack (stack は message を含む) で約 20 KB になる。cause の連鎖や AggregateError では、文字列の数だけ行が長くなる (cause が 3 段なら約 60 KB、要素 10 個の AggregateError なら約 600 KB)。
// 切るのは後ろ側で、原因に近い先頭が残る。
const MAX_STRING_LENGTH = 10_000;

// 属性の値。OTLP の AnyValue のうち、ここで使うもの (文字列・数値・真偽値・配列・map)。
type Primitive = string | number | boolean;
type Value = Primitive | Value[] | { [key: string]: Value };

// max 文字を超えたら切り、切った文字数を末尾に付ける。
function truncate(value: string, max: number): string {
  return value.length > max
    ? `${value.slice(0, max)}... ${value.length - max} more characters`
    : value;
}

// primitive 以外の値を、util.inspect で文字列にする。
// 循環は [Circular]、getter は呼ばずに [Getter]、深さの上限より深い object は [Object] になる。
// 結果が MAX_TEXT_LENGTH を超えたら切り、切った文字数を末尾に付ける。
function text(value: unknown): string {
  return truncate(inspect(value, INSPECT_OPTIONS), MAX_TEXT_LENGTH);
}

// 属性の値 1 つを写す。
// 文字列は MAX_STRING_LENGTH で切り、bigint は文字列にして同じく切る。数値と真偽値はそのまま (NaN と Infinity は JSON で null になり、安全な整数の範囲を超える整数は int64 として読めないので、文字列にする)。
// undefined と null は属性にしない (undefined を返す)。それ以外 (object・関数・symbol) は text にする。
function simple(value: unknown): Primitive | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "bigint") {
    return truncate(value.toString(), MAX_STRING_LENGTH);
  }
  if (typeof value === "string") {
    return truncate(value, MAX_STRING_LENGTH);
  }
  if (typeof value === "number") {
    // 安全な整数の範囲を超える整数は、intValue が指数表記になり int64 として読めないので、文字列にする。
    return Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
      ? value
      : String(value);
  }
  if (typeof value === "boolean") {
    return value;
  }
  return text(value);
}

// 値を String で文字列にする。Error でない cause・errors の要素・err の値と、段数を超えた Error と、err 以外の key の Error に使う。
// util.inspect では開かないので、object の中身 (headers や body など) は出ない。MAX_STRING_LENGTH で切る。
function stringOf(value: unknown): string {
  return truncate(String(value), MAX_STRING_LENGTH);
}

// map を、継承した名前 (__proto__・constructor など) と重ならない prototype の無い object で作る。
function dict(): Record<string, Value> {
  return Object.create(null);
}

// properties に載せる名前。要求の body や URL (interaction の token を含む) を property に持つ例外 (discord.js の DiscordAPIError 等) が在り、
// 本文を DEBUG 以外に出さない規約に反しないように、この名前だけを許可する。
const PROPERTY_KEYS = ["code", "status", "errno", "syscall", "method"] as const;

// Error 自身の列挙可能な property のうち、PROPERTY_KEYS の名前で、値が文字列か有限の数値のものの map。
// それ以外の名前と値 (object・真偽値・bigint・NaN・Infinity など) は載せない。
// property が 1 つも無ければ undefined。
function properties(err: Error): Record<string, Value> | undefined {
  const own = Object.keys(err);
  const result = dict();
  let count = 0;
  for (const key of PROPERTY_KEYS) {
    if (!own.includes(key)) {
      continue;
    }
    const value = (err as unknown as Record<string, unknown>)[key];
    if (
      typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      // 文字列は切り、安全な整数の範囲を超える整数は文字列にする (simple の扱い)。
      result[key] = simple(value) as Primitive;
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
}

// Error を type・message・stacktrace・properties・cause・errors を持つ map にする。
// depth は err が cause の何段目か (文脈に直接在る Error は 0)。cause と errors の Error は depth が MAX_CAUSE_DEPTH より小さい間だけ開く。
function errorParts(err: Error, depth: number): Record<string, Value> {
  const result = dict();
  const type = simple(err.name);
  const message = simple(err.message);
  const stacktrace = simple(err.stack);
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
    result.errors = aggregated(err, depth);
  }
  return result;
}

// 値が Error で段数の内なら開き、それ以外 (Error でない値と、段数を超えた Error) は String の文字列にする。
function open(value: unknown, depth: number): Value {
  return value instanceof Error && depth < MAX_CAUSE_DEPTH
    ? errorParts(value, depth + 1)
    : stringOf(value);
}

// err の cause。
// cause が無い Error と、cause が undefined の Error は、属性を出さない。null は文字列 "null" で残す。
function causeOf(err: Error, depth: number): Value | undefined {
  const { cause } = err;
  return cause === undefined ? undefined : open(cause, depth);
}

// AggregateError の errors。要素が Error なら開き、MAX_AGGREGATED_ERRORS 個まで。
// cause の undefined は属性を出さないが、errors の undefined の要素は、配列の位置を保つために文字列で残す。この違いは意図したもの。
function aggregated(err: AggregateError, depth: number): Value {
  const { errors } = err;
  if (!Array.isArray(errors)) {
    return stringOf(errors);
  }
  const items: Value[] = errors
    .slice(0, MAX_AGGREGATED_ERRORS)
    .map((item: unknown) => open(item, depth));
  if (errors.length > MAX_AGGREGATED_ERRORS) {
    items.push(`... ${errors.length - MAX_AGGREGATED_ERRORS} more errors`);
  }
  return items;
}

// err から作る属性の名前。文脈に同じ名前の key が在っても、err の側が勝つ (文脈の側を捨てる)。
const EXCEPTION_KEYS = [
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "todaimori.exception.properties",
  "todaimori.exception.cause",
  "todaimori.exception.errors",
] as const;

// err の値を exception.* と todaimori.exception.* の属性にする。Error でない値は exception.message に入れる。
function exceptionAttributes(value: unknown): Record<string, Value> {
  const result = dict();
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
    // undefined・null・数値・真偽値も含め、Error でない値は常に文字列にする。
    result["exception.message"] = stringOf(value);
  }
  return result;
}

// 文脈を属性の map にする。
// exception.* と todaimori.exception.* に開くのは、key が err の値だけ。ほかの key の値そのものが Error なら、その key の下に String の文字列で載せる。
// 値が object や配列なら util.inspect の文字列になり、中に在る Error も開かれる (property も含む)。
// err という key が在れば、文脈の exception.* と todaimori.exception.* の key は捨て、err から作った属性を出す。
function attributesOf(
  context: Record<string, unknown> | undefined,
): Record<string, Value> {
  const attributes = dict();
  let exception: Record<string, Value> | undefined;
  for (const [key, value] of Object.entries(context ?? {})) {
    if (key === "err") {
      exception = exceptionAttributes(value);
    } else if (value instanceof Error) {
      attributes[key] = stringOf(value);
    } else {
      const simpleValue = simple(value);
      if (simpleValue !== undefined) {
        attributes[key] = simpleValue;
      }
    }
  }
  if (exception === undefined) {
    return attributes;
  }
  for (const name of EXCEPTION_KEYS) {
    delete attributes[name];
  }
  return Object.assign(attributes, exception);
}

// exporter が使い回す decoder。
const decoder = new TextDecoder();

// 1 件ずつ OTLP の JSON にして、末尾に改行を付けて out へ書く exporter。
// 1 回の export に記録が複数来ても、1 行に 1 件になるように 1 件ずつ serialize する。
// 失敗 (serialize・write) は握りつぶし、SDK へは成功を返す。出力の失敗を、出力する先が無い。
function createExporter(out: Output): LogRecordExporter {
  return {
    export(logs, resultCallback) {
      for (const log of logs) {
        try {
          const bytes = JsonLogsSerializer.serializeRequest([log]);
          if (bytes !== undefined) {
            out.write(`${decoder.decode(bytes)}\n`);
          }
        } catch {
          // この 1 件だけ捨てる。
        }
      }
      // ExportResultCode.SUCCESS は 0。
      resultCallback({ code: 0 });
    },
    shutdown: () => Promise.resolve(),
    forceFlush: () => Promise.resolve(),
  };
}

// service.name の resource。OTEL_SERVICE_NAME が在ればそれ、無ければ serviceName。
// resource の merge は引数側が勝つ。
function createResource(serviceName: string) {
  const base = resourceFromAttributes({ "service.name": serviceName });
  try {
    return base.merge(detectResources({ detectors: [serviceNameEnvDetector] }));
  } catch {
    return base;
  }
}

// 時刻。Temporal.Instant を OTel の HrTime ([秒, ナノ秒]) にする。now が投げたら undefined にして、SDK に現在時刻を取らせる。
function timeOf(now: () => Temporal.Instant): [number, number] | undefined {
  try {
    const ns = now().epochNanoseconds;
    const sec = ns / 1_000_000_000n;
    return [Number(sec), Number(ns - sec * 1_000_000_000n)];
  } catch {
    return undefined;
  }
}

// out は出力先。level はログレベルの下限で、既定は INFO。これより低いログレベルは出さない。serviceName は resource の service.name の既定 (環境変数 OTEL_SERVICE_NAME が優先) と scope の名前。now は時刻の取り方 (Temporal.Instant を返す) で、テストから固定できるようにする。
// 出力の失敗で、呼び出し元も process も落とさない。
// - SDK・serializer・write・now・文脈の読み取りが同期に投げた失敗は、ここで握りつぶす。
//   文脈の関数の呼び出し・読み取り・文字列化が投げた行は、属性を付けずに msg とログレベルだけで出す。
// - 非同期に届く失敗 (EPIPE など) は stream の error event になる。出力が on を持てば、error の listener を 1 度だけ付けて捨てる。
//   出力の失敗は出力へ書けないので、記録しない。
export function createLogger(deps: {
  out: Output;
  level?: LogLevel;
  serviceName?: string;
  now?: () => Temporal.Instant;
}): Logger {
  const minLevel = deps.level ?? "INFO";
  // 空文字は既定の名前に落とす。
  const serviceName = deps.serviceName || DEFAULT_SERVICE_NAME;
  const now = deps.now ?? (() => Temporal.Now.instant());
  try {
    deps.out.on?.("error", () => {});
  } catch {
    // listener を付けられない出力は、そのまま使う。
  }
  let sdkLogger: ReturnType<LoggerProvider["getLogger"]> | undefined;
  try {
    const provider = new LoggerProvider({
      resource: createResource(serviceName),
      processors: [
        new SimpleLogRecordProcessor({ exporter: createExporter(deps.out) }),
      ],
    });
    sdkLogger = provider.getLogger(serviceName);
  } catch {
    // SDK を組めなければ、何も出さない。
  }
  function emit(level: LogLevel, msg: string, context?: LogContext): void {
    if (!isLevelEnabled(minLevel, level)) {
      return;
    }
    const time = timeOf(now);
    const record = {
      severityNumber: SEVERITY_NUMBERS[level],
      severityText: level,
      body: msg,
      ...(time === undefined
        ? {}
        : { timestamp: time, observedTimestamp: time }),
    };
    try {
      sdkLogger?.emit({
        ...record,
        attributes: attributesOf(
          typeof context === "function" ? context() : context,
        ),
      });
    } catch {
      // 文脈の組み立て・読み取り・文字列化が失敗しても、失敗が起きた事実は残すため、属性を付けずに出し直す。
      try {
        sdkLogger?.emit(record);
      } catch {
        // 出力の失敗を、出力する先が無い。呼び出し元の処理を止めない。
      }
    }
  }
  return {
    debug: (msg, context) => emit("DEBUG", msg, context),
    info: (msg, context) => emit("INFO", msg, context),
    warn: (msg, context) => emit("WARN", msg, context),
    error: (msg, context) => emit("ERROR", msg, context),
  };
}
