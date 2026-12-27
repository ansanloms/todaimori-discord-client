// Discord へ出すもの (投稿・入力中の表示・承認と質問) の組み立て。
import type { Logger } from "../logging/logging.ts";
import type { AnswerApi } from "../server/answers.ts";
import { createApprovals } from "./approvals.ts";
import type { Approvals } from "./approvals.ts";
import type { createBot } from "./bot.ts";
import { formatNotice } from "./notice.ts";
import type { Notice } from "./notice.ts";
import { createPendingTable } from "./pending.ts";
import { discordPlaces } from "./place.ts";
import { createPoster, discordChannels } from "./post.ts";
import { createQuestions } from "./questions.ts";
import type { Questions } from "./questions.ts";
import { routeConversation } from "./route.ts";
import type { Speakers } from "./speakers.ts";
import { discordTemplateVars } from "./template-vars.ts";
import { createTyping } from "./typing.ts";

// 期限を過ぎた承認・質問の投稿を見回る間隔。
const ORPHAN_SWEEP_MS = 30_000;

export function createDiscordOutput(options: {
  client: ReturnType<typeof createBot>;
  idPrefix: string;
  guildId: string;
  logger: Logger;
  answers: AnswerApi;
  speakers: Speakers;
}) {
  const { client, idPrefix, guildId, logger, answers, speakers } = options;
  const templateVars = discordTemplateVars(client, { guildId }, logger);
  const resolveChannel = discordChannels(client);
  const lookupPlace = discordPlaces(client);
  const poster = createPoster({
    idPrefix,
    guildId,
    resolveChannel,
    logger,
    speaker: (correlationId) => speakers.take(correlationId),
  });
  // 失敗の通知。その会話の channel へ、poster の直列キューに載せて投稿する。
  // 投稿先が channel でない会話 (foreign・scheduler・invalid) には通知しない。投稿の失敗は poster がログに残す。
  const notifyFailure = (conversationId: string, notice: Notice): void => {
    const route = routeConversation(idPrefix, conversationId);
    if (route.kind !== "channel") {
      return;
    }
    void poster.run(
      conversationId,
      route.channelId,
      (channel) => channel.send(formatNotice(notice)),
      "失敗の通知の投稿に失敗した。",
    );
  };
  const typing = createTyping({ idPrefix, guildId, resolveChannel, logger });
  const table = createPendingTable();
  const approvals = createApprovals({
    idPrefix,
    poster,
    table,
    answers,
    logger,
  });
  const questions = createQuestions({
    idPrefix,
    poster,
    table,
    answers,
    logger,
  });
  return {
    templateVars,
    lookupPlace,
    poster,
    notifyFailure,
    typing,
    approvals,
    questions,
  };
}

export type DiscordOutput = ReturnType<typeof createDiscordOutput>;

// 期限を過ぎても終了のイベントが届かない投稿を閉じる見回り。server の再起動と、SSE の切断中の解決がこれに当たる。
export function startOrphanSweep(
  approvals: Pick<Approvals, "expire">,
  questions: Pick<Questions, "expire">,
) {
  const timer = setInterval(() => {
    const now = Temporal.Now.instant();
    approvals.expire(now);
    questions.expire(now);
  }, ORPHAN_SWEEP_MS);
  timer.unref();
  return timer;
}
