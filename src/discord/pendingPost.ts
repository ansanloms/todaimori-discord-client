import { MessageFlags } from "discord.js";
import type {
  ButtonInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from "discord.js";
import type { LogAttributes, Logger } from "../logging/logging.ts";
import { parseInstant } from "../time.ts";
import type { PendingEntry, PendingTable } from "./pending.ts";
import type { ComponentMessage, Poster } from "./post.ts";
import { staleContent } from "./text.ts";

// 承認と質問が共有する、部品付きの投稿の書き換えと、interaction の応答の部品。

const STALE_NOTICE = "この投稿は無効になった。新しい投稿が別にありうる。";
const NOT_FOUND_NOTICE = "既に答えが出たか、期限が切れたか、打ち切られた。";
const REJECTED_NOTICE = "送れなかった。";
export const RETRY_NOTICE = "送れなかった。もう一度押す。";
// 投稿先の無い定期実行の承認・質問を自動で断るときの理由。
export const NO_CHANNEL_APPROVAL_COMMENT =
  "投稿先の無い定期実行なので、自動で拒否した。";
export const NO_CHANNEL_QUESTION_COMMENT =
  "投稿先の無い定期実行なので、自動で断った。";

export type ComponentInteraction =
  ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

export function ephemeral(content: string) {
  return { content, flags: MessageFlags.Ephemeral as const };
}

// 404 を受けた、または古い投稿。
export type InvalidOutcome = { kind: "invalid" };

export type RewriterOptions<Result> = {
  poster: Pick<Poster, "run">;
  table: PendingTable;
  logger: Logger;
  // 書き換える本文。undefined なら編集しない。
  render(
    entry: PendingEntry,
    outcome: Result | InvalidOutcome,
  ): string | undefined;
  // 閉じた鍵を覚える上限。省くと CLOSED_LIMIT。テストで小さくするための口。
  closedLimit?: number;
};

// 閉じた鍵を覚える件数の上限。超えたら最も古い鍵を捨てる。
const CLOSED_LIMIT = 1000;

export type Rewriter<Result> = {
  // 結果の表示に書き換え、成否に関わらず項目を消す。
  settle(key: string, outcome: Result): void;
  // 「無効」に書き換えて部品を外す。項目は残す。
  invalidate(key: string): void;
  // 解決のイベントを受けた、または「無効」に書き換えを積んだ鍵。書き換えの完了を待たず、同期に答える。項目を消した後も、上限まで覚える。
  // 閉じた投稿は、後から来た操作で部品を描き戻してはならない。
  isClosed(key: string): boolean;
};

export function createRewriter<Result>(
  options: RewriterOptions<Result>,
): Rewriter<Result> {
  const { poster, table, logger, render } = options;
  const closedLimit = options.closedLimit ?? CLOSED_LIMIT;

  // 閉じた鍵の記録。settled は解決のイベントを受けた鍵で、同期に印を付け、遅れて走る「無効」の書き換えが結果の表示を上書きしないようにする。
  // invalidated は「無効」の書き換えを積んだ鍵で、404 の後も項目は残るので、操作の側が弾けるよう記録する。
  // 項目を消した後も残す。古い投稿の操作を、投稿に触れずに断るため。上限を超えたら最も古い鍵を、項目ごと捨てる。
  const closed = new Map<string, "settled" | "invalidated">();
  const close = (key: string, state: "settled" | "invalidated") => {
    // 入れ直して、最も新しい位置に置く。
    closed.delete(key);
    closed.set(key, state);
    if (closed.size > closedLimit) {
      const oldest = closed.keys().next().value;
      if (oldest !== undefined) {
        closed.delete(oldest);
        table.delete(oldest);
      }
    }
  };

  // 投稿を書き換える。結果の表示なら成否に関わらず項目を消す。
  // 「無効」(404) は項目を残す。後から解決のイベントが届けば結果の表示で上書きするため。
  // 待ち行列の順で走るので、投稿の完了より先に解決が届いても投稿の後になる。
  const rewrite = (key: string, outcome: Result | InvalidOutcome) => {
    const entry = table.get(key);
    if (entry === undefined) {
      return;
    }
    const invalid = (outcome as InvalidOutcome).kind === "invalid";
    if (invalid && closed.get(key) === "settled") {
      return;
    }
    if (invalid) {
      if (!closed.has(key)) {
        close(key, "invalidated");
      }
    } else {
      close(key, "settled");
    }
    const { conversationId, channelId } = entry;
    poster
      .run(conversationId, channelId, async (channel) => {
        // 積んだ後に状態が変わりうるので、走る時点で引き直す。
        const current = table.get(key);
        if (current?.messageId === undefined) {
          // 投稿に失敗している。編集する先が無い。
          return;
        }
        if (invalid && closed.get(key) === "settled") {
          // 解決のイベントを受けた後なので、結果の表示を「無効」で潰さない。
          return;
        }
        const content = render(current, outcome);
        if (content === undefined) {
          return;
        }
        await channel.edit(current.messageId, { content, components: [] });
      })
      .then(
        () => {
          if (!invalid) {
            table.delete(key);
          }
        },
        (error: unknown) => {
          logger.error("投稿の書き換えの後始末に失敗した。", { err: error });
        },
      );
  };

  return {
    settle: (key, outcome) => rewrite(key, outcome),
    invalidate: (key) => rewrite(key, { kind: "invalid" }),
    isClosed: (key) => closed.has(key),
  };
}

// 期限を過ぎても終了のイベントが届かない投稿を、期限切れとみなすまでの猶予。
// server の SEEN_GRACE と同じ値にする。server と client の時計のずれと、期限の直後に届くイベントを見込むため。
// src/discord/ は src/server/ を値では import できないので、ここに置く。
const ORPHAN_GRACE = Temporal.Duration.from({ seconds: 60 });

export type OrphanSettlers = {
  // 期限 + ORPHAN_GRACE を過ぎた項目を「結果を受け取れなかった」で閉じる。期限が日時として読めない項目は触らない。
  // 一度閉じに出した項目は、対応表から消えるまで出し直さない。
  expire(now: Temporal.Instant): void;
  // 全項目を「停止」で閉じる。
  stop(): void;
};

// 答えを待たなくなった投稿を閉じる口。書き換えは rewriter の経路 (会話ごとの待ち行列) に乗る。
export function createOrphanSettlers<
  K extends PendingEntry["kind"],
  Result,
>(options: {
  table: PendingTable;
  rewriter: Pick<Rewriter<Result>, "settle">;
  kind: K;
  expiresAt(entry: Extract<PendingEntry, { kind: K }>): string;
  // 閉じるときに、ログへ載せる識別の値。
  logFields(entry: Extract<PendingEntry, { kind: K }>): LogAttributes;
  // 「承認」「質問」。ログの文に入れる。
  label: string;
  logger: Logger;
  lost: Result;
  stopped: Result;
}): OrphanSettlers {
  const { table, rewriter, kind, expiresAt, logger, label } = options;
  // expire が settle に出した鍵。書き換えが終わらない項目を、見回りのたびに積み直さないため。
  const submitted = new Set<string>();
  const entries = () =>
    table
      .list()
      .filter(
        (entry): entry is Extract<PendingEntry, { kind: K }> =>
          entry.kind === kind,
      );
  return {
    expire(now) {
      // 対応表に無くなった鍵は捨てる。Set を増やし続けない。
      const live = new Set(table.list().map((entry) => entry.key));
      for (const key of submitted) {
        if (!live.has(key)) {
          submitted.delete(key);
        }
      }
      for (const entry of entries()) {
        if (submitted.has(entry.key)) {
          continue;
        }
        const deadline = parseInstant(expiresAt(entry));
        if (
          deadline !== undefined &&
          Temporal.Instant.compare(deadline, now.subtract(ORPHAN_GRACE)) < 0
        ) {
          submitted.add(entry.key);
          // 判定は client の時計による。client の時計が進んでいると、server がまだ待っている投稿も閉じる。
          logger.warn(
            `期限 + 猶予を過ぎても終了のイベントが届かない${label}の投稿を閉じる。`,
            options.logFields(entry),
          );
          rewriter.settle(entry.key, options.lost);
        }
      }
    },
    stop() {
      for (const entry of entries()) {
        rewriter.settle(entry.key, options.stopped);
      }
    },
  };
}

// 投稿先の無い会話の承認・質問を自動で断る。失敗してもログに残すだけで、投げない。
export function autoRefuse(options: {
  logger: Logger;
  send(): Promise<{ status: number }>;
  fields: LogAttributes;
  // 断れたときと、断れなかったとき (warn と error で共通) のログの文。
  done: string;
  failed: string;
}): void {
  const { logger, fields } = options;
  options.send().then(
    (result) => {
      if (result.status === 204) {
        logger.info(options.done, fields);
      } else {
        logger.warn(options.failed, {
          ...fields,
          "http.response.status_code": result.status,
        });
      }
    },
    (error: unknown) => {
      logger.error(options.failed, { ...fields, err: error });
    },
  );
}

// 項目を対応表に足した後で投稿し、投稿の ID を項目に記録する。投稿できなければ項目を消す。
export function postTracked(options: {
  poster: Pick<Poster, "run">;
  table: PendingTable;
  logger: Logger;
  key: string;
  conversationId: string;
  channelId: string;
  // 投稿する中身。待ち行列で走る時点で組む。
  message(): ComponentMessage;
  postedMessage: string;
  postedFields: LogAttributes;
  cleanupFailedMessage: string;
}): void {
  const { poster, table, logger, key } = options;
  poster
    .run(options.conversationId, options.channelId, async (channel) => {
      const messageId = await channel.post(options.message());
      table.setMessageId(key, messageId);
      logger.debug(options.postedMessage, options.postedFields);
    })
    .then(
      (posted) => {
        if (!posted) {
          // 答えは期限切れに任せる。
          table.delete(key);
        }
      },
      (error: unknown) => {
        logger.error(options.cleanupFailedMessage, { err: error });
      },
    );
}

// 解決または却下のイベントを、投稿している項目の書き換えに回す。
export function settleEvent<Result>(options: {
  table: PendingTable;
  rewriter: Pick<Rewriter<Result>, "settle">;
  logger: Logger;
  kind: PendingEntry["kind"];
  id: string;
  outcome: Result;
  ignoredMessage: string;
  ignoredFields: LogAttributes;
}): void {
  const { table, rewriter, logger } = options;
  const entry = table.findByServerId(options.kind, options.id);
  if (entry === undefined) {
    logger.debug(options.ignoredMessage, options.ignoredFields);
    return;
  }
  rewriter.settle(entry.key, options.outcome);
}

// 鍵が対応表に無い、または別の投稿の鍵。部品を外して無効にし、新しい投稿が別にありうることを伝える。
export async function handleStale(
  interaction: ComponentInteraction,
  logger: Logger,
): Promise<void> {
  logger.debug("対応表に無い投稿の操作を無効として片付ける。");
  if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
    await interaction.reply(ephemeral(STALE_NOTICE));
    return;
  }
  if (interaction.message.components.length === 0) {
    // 既に結果を表示した投稿。書き換えず、答えが出ていることだけ伝える。
    await interaction.reply(ephemeral(NOT_FOUND_NOTICE));
    return;
  }
  await interaction.update({
    content: staleContent(interaction.message.content),
    components: [],
  });
  await interaction.followUp(ephemeral(STALE_NOTICE));
}

// interaction を扱える項目を返す。扱えなければ、利用者へ知らせて undefined を返す。呼び出し側は何もせず終える。
// 閉じた鍵は投稿に触れず NOT_FOUND_NOTICE だけを返す。投稿の最終の内容は rewriter だけが書く。
// 閉じた鍵の判定は古い投稿の判定より先に置く。解決して項目が消えた鍵は、古い投稿の判定も真になるため。
export async function usableEntry<K extends PendingEntry["kind"]>(
  interaction: ComponentInteraction,
  options: {
    table: PendingTable;
    rewriter: Pick<Rewriter<never>, "isClosed">;
    key: string;
    kind: K;
    logger: Logger;
  },
): Promise<Extract<PendingEntry, { kind: K }> | undefined> {
  const { table, rewriter, key, kind, logger } = options;
  if (rewriter.isClosed(key)) {
    await interaction.reply(ephemeral(NOT_FOUND_NOTICE));
    return undefined;
  }
  const entry = table.get(key);
  if (isStaleEntry(entry, kind, interaction)) {
    await handleStale(interaction, logger);
    return undefined;
  }
  // isStaleEntry が偽なら、項目は在って種別も合う。型 K からは絞れないので断定する。
  return entry as Extract<PendingEntry, { kind: K }>;
}

// 項目が無い、種別が違う、別の投稿の鍵なら古い。
// 再起動の前の投稿の鍵が衝突しても答えないよう、投稿の ID も照合する。modal は投稿から開かれた場合だけ照合する。
export function isStaleEntry<K extends PendingEntry["kind"]>(
  entry: PendingEntry | undefined,
  kind: K,
  interaction: ComponentInteraction,
): entry is undefined | Exclude<PendingEntry, { kind: K }> {
  if (entry === undefined || entry.kind !== kind) {
    return true;
  }
  if (interaction.isModalSubmit()) {
    return (
      interaction.isFromMessage() && entry.messageId !== interaction.message.id
    );
  }
  return entry.messageId !== interaction.message.id;
}

export type ReportOptions = {
  // 404 のとき。投稿を「無効」に書き換える。
  onNotFound(): void;
  logger: Logger;
  // 「承認」「質問」。ログの文に入れる。
  label: string;
  // ログに載せる識別の値。答えの中身は入れない。
  fields: LogAttributes;
  // debug にだけ載せる答えの中身。
  debugFields?: LogAttributes;
  // 受け付けられなかった答えの中身を debug に出すときの文。
  rejectedDebugMessage?: string;
};

// deferUpdate 済みの interaction から答えを送り、結果を利用者へ知らせる。
export async function reportAnswer(
  interaction: ComponentInteraction,
  send: () => Promise<{ status: number; detail?: string }>,
  options: ReportOptions,
): Promise<void> {
  const { logger, label, fields, debugFields } = options;
  let result: { status: number; detail?: string };
  try {
    result = await send();
  } catch (error) {
    logger.error(`${label}の答えを server へ送れなかった。`, {
      ...fields,
      err: error,
    });
    await interaction.followUp(ephemeral(RETRY_NOTICE));
    return;
  }
  if (result.status === 204) {
    // 投稿の書き換えは解決のイベントに任せる。
    logger.debug(`${label}の答えを送った。`, { ...fields, ...debugFields });
    return;
  }
  if (result.status === 404) {
    logger.debug(`${label}の答えが 404 だった。`, fields);
    await interaction.followUp(ephemeral(NOT_FOUND_NOTICE));
    options.onNotFound();
    return;
  }
  logger.error(`server が${label}の答えを受け付けなかった。`, {
    ...fields,
    "http.response.status_code": result.status,
    "todaimori.failure.detail": result.detail,
  });
  if (debugFields !== undefined) {
    logger.debug(
      options.rejectedDebugMessage ?? "受け付けられなかった答えの内容。",
      { ...fields, ...debugFields },
    );
  }
  await interaction.followUp(
    ephemeral(result.status === 400 ? REJECTED_NOTICE : RETRY_NOTICE),
  );
}
