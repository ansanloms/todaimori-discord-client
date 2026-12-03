import type {
  ButtonInteraction,
  Interaction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from "discord.js";
import type { ServerEvent } from "../server/events.ts";
import type { Logger } from "../logger.ts";
import type { AnswerApi, QuestionAnswer } from "../server/answers.ts";
import type { Question } from "../server/state.ts";
import { parseCustomId } from "./customId.ts";
import { interactionTypeName } from "./interactions.ts";
import type { PendingEntry, PendingTable } from "./pending.ts";
import {
  RETRY_NOTICE,
  NO_CHANNEL_QUESTION_COMMENT,
  createOrphanSettlers,
  createRewriter,
  ephemeral,
  reportAnswer,
  usableEntry,
} from "./pendingPost.ts";
import type { InvalidOutcome } from "./pendingPost.ts";
import type { Poster } from "./post.ts";
import {
  buildAnswers,
  emptyDraft,
  selectOptions,
  setTexts,
  unanswered,
} from "./questionDraft.ts";
import {
  COMMENT_INPUT_ID,
  declineModal,
  questionComponents,
  questionContent,
  questionResultContent,
  textInputId,
  textModal,
} from "./questionView.ts";
import type { QuestionOutcome } from "./questionView.ts";
import { channelIdOrSkip, routeConversation } from "./route.ts";
import type { SchedulerChannelResolver } from "./route.ts";

export type QuestionsOptions = {
  idPrefix: string;
  poster: Pick<Poster, "run">;
  table: PendingTable;
  answers: Pick<AnswerApi, "answerQuestion">;
  logger: Logger;
  // 定期実行の一時的な会話の投稿先を引く。
  // 投稿先の無い定期実行の質問は、待たせずに自動で断る。
  schedulerChannel?: SchedulerChannelResolver;
};

export type Questions = {
  // 同期で返す。投稿と書き換えは会話ごとに順に、裏で行う。例外は投げない。
  onEvent(event: ServerEvent, state: { duplicate: boolean }): void;
  // select・ボタン・modal の submit を扱う。応答の失敗は呼び出し側 (入口) が受ける。
  handle(interaction: Interaction): Promise<void>;
  // 期限 + 猶予を過ぎても終了のイベントが届かない投稿を「期限を過ぎた。結果は受け取れなかった。」に書き換える。
  expire(now: Temporal.Instant): void;
  // 待ちの投稿をすべて「client を止めた」旨に書き換える。poster を閉じる前に呼ぶ。
  stop(): void;
};

type QuestionEntry = Extract<PendingEntry, { kind: "question" }>;

export function createQuestions(options: QuestionsOptions): Questions {
  const { idPrefix, poster, table, answers, logger, schedulerChannel } =
    options;

  const rewriter = createRewriter<Exclude<QuestionOutcome, InvalidOutcome>>({
    poster,
    table,
    logger,
    render: (entry, outcome) =>
      entry.kind === "question"
        ? questionResultContent(entry.question, outcome)
        : undefined,
  });

  // 投稿先の無い会話の質問を断る。失敗してもログに残すだけで、投げない。
  const autoDecline = (questionId: string, conversationId: string): void => {
    const fields = {
      "todaimori.conversation.id": conversationId,
      "todaimori.question.id": questionId,
    };
    answers
      .answerQuestion(questionId, {
        answer: "decline",
        comment: NO_CHANNEL_QUESTION_COMMENT,
      })
      .then(
        (result) => {
          if (result.status === 204) {
            logger.info("投稿先の無い定期実行の質問を断った。", fields);
          } else {
            logger.warn("投稿先の無い定期実行の質問を断れなかった。", {
              ...fields,
              "http.response.status_code": result.status,
            });
          }
        },
        (error: unknown) => {
          logger.error("投稿先の無い定期実行の質問を断れなかった。", {
            ...fields,
            err: error,
          });
        },
      );
  };

  const onRequested = (question: Question, duplicate: boolean) => {
    const conversationId = question.conversation.id;
    // 再現の質問も server では待ちのままなので、投稿先が無ければ同じく断る。
    if (
      routeConversation(idPrefix, conversationId, schedulerChannel).kind ===
      "scheduler"
    ) {
      autoDecline(question.id, conversationId);
      return;
    }
    const channelId = channelIdOrSkip(
      logger,
      idPrefix,
      conversationId,
      {
        dropped: "対象外の会話の質問を捨てた。",
        invalid: "会話 ID から質問の投稿先を決められない。",
      },
      schedulerChannel,
    );
    if (channelId === undefined) {
      return;
    }
    if (duplicate) {
      logger.debug("再現の質問なので投稿しない。", {
        "todaimori.conversation.id": conversationId,
        "todaimori.question.id": question.id,
      });
      return;
    }
    logger.debug("質問を受け取った。", {
      "todaimori.conversation.id": conversationId,
      "todaimori.question.id": question.id,
      "todaimori.question.item_count": question.questions.length,
    });
    const draft = emptyDraft(question);
    const key = table.add({
      kind: "question",
      question,
      draft,
      conversationId,
      channelId,
    });
    poster
      .run(conversationId, channelId, async (channel) => {
        const messageId = await channel.post({
          content: questionContent(question, draft),
          components: questionComponents(key, question, draft),
        });
        table.setMessageId(key, messageId);
        logger.debug("質問を投稿した。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.question.id": question.id,
        });
      })
      .then(
        (posted) => {
          if (!posted) {
            // 答えは期限切れに任せる。
            table.delete(key);
          }
        },
        (error: unknown) => {
          logger.error("質問の投稿の後始末に失敗した。", { err: error });
        },
      );
  };

  const onEvent: Questions["onEvent"] = (event, state) => {
    try {
      if (event.type === "question.requested") {
        onRequested(event.question, state.duplicate);
        return;
      }
      if (
        event.type === "question.resolved" ||
        event.type === "question.rejected"
      ) {
        const entry = table.findByServerId("question", event.question.id);
        if (entry === undefined) {
          logger.debug("投稿していない質問の解決を無視した。", {
            "todaimori.question.id": event.question.id,
          });
          return;
        }
        if (event.type === "question.resolved") {
          rewriter.settle(entry.key, {
            kind: "resolved",
            answers: event.answers,
          });
        } else {
          rewriter.settle(entry.key, {
            kind: "rejected",
            reason: event.reason,
            comment: event.comment,
          });
        }
      }
    } catch (error) {
      logger.error("質問のイベントの処理に失敗した。", {
        err: error,
        "todaimori.event.type": event.type,
      });
    }
  };

  // deferUpdate 済みの interaction から答えを送り、結果を利用者へ知らせる。
  const send = (
    interaction: ButtonInteraction | ModalSubmitInteraction,
    entry: QuestionEntry,
    json: QuestionAnswer,
  ) =>
    reportAnswer(
      interaction,
      () => answers.answerQuestion(entry.question.id, json),
      {
        logger,
        label: "質問",
        fields: {
          "todaimori.conversation.id": entry.conversationId,
          "todaimori.question.id": entry.question.id,
          "todaimori.question.answer": json.answer,
        },
        debugFields:
          json.answer === "reply"
            ? { "todaimori.question.answers": JSON.stringify(json.answers) }
            : json.comment !== undefined
              ? { "todaimori.question.comment": json.comment }
              : undefined,
        onNotFound: () => rewriter.invalidate(entry.key),
      },
    );

  // 対応表の今の入力中の答えから描き直す。
  // 投稿の内容を書く経路は会話の待ち行列の 1 本に寄せる。task は先に積み、応答を返してから完了を待つ。
  // 本文と部品は走る時点で対応表を引き直して組むので、続けた操作でも最後の入力が描かれる。
  const redraw = async (
    interaction: StringSelectMenuInteraction | ModalSubmitInteraction,
    entry: QuestionEntry,
    key: string,
  ) => {
    const done = poster.run(
      entry.conversationId,
      entry.channelId,
      async (channel) => {
        const current = table.get(key);
        if (
          current === undefined ||
          current.kind !== "question" ||
          current.messageId === undefined ||
          rewriter.isClosed(key)
        ) {
          return;
        }
        await channel.edit(current.messageId, {
          content: questionContent(current.question, current.draft),
          components: questionComponents(key, current.question, current.draft),
        });
      },
    );
    await interaction.deferUpdate();
    await done;
  };

  const handleSelect = async (interaction: StringSelectMenuInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (parsed?.kind !== "qs" || parsed.action !== "sel") {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "select",
      });
      return;
    }
    const entry = await usableEntry(interaction, {
      table,
      rewriter,
      key: parsed.key,
      kind: "question",
      logger,
    });
    if (entry === undefined) {
      return;
    }
    // await をまたがず、引いた時点の項目から新しい draft を作って置く。
    table.setDraft(
      parsed.key,
      selectOptions(
        entry.question,
        entry.draft,
        parsed.index,
        interaction.values,
      ),
    );
    await redraw(interaction, entry, parsed.key);
  };

  const handleButton = async (interaction: ButtonInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (
      parsed?.kind !== "qs" ||
      (parsed.action !== "send" &&
        parsed.action !== "text" &&
        parsed.action !== "decline")
    ) {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "button",
      });
      return;
    }
    // 結果の表示や「無効」への書き換えが済む前でも、閉じた投稿の答えは送らず、modal も開かない。
    const entry = await usableEntry(interaction, {
      table,
      rewriter,
      key: parsed.key,
      kind: "question",
      logger,
    });
    if (entry === undefined) {
      return;
    }
    if (parsed.action === "text") {
      // modal は最初の応答として出すしかない。
      await interaction.showModal(
        textModal(parsed.key, entry.question, entry.draft),
      );
      return;
    }
    if (parsed.action === "decline") {
      await interaction.showModal(declineModal(parsed.key));
      return;
    }
    const missing = unanswered(entry.question, entry.draft);
    if (missing.length > 0) {
      const names = missing.map((i) => `Q${i + 1}`).join("、");
      await interaction.reply(ephemeral(`答えていない問いがある: ${names}。`));
      return;
    }
    // 送る body は await の前に組む。待つ間に入力が変わっても、押した時点の答えを送る。
    const json: QuestionAnswer = {
      answer: "reply",
      answers: buildAnswers(entry.question, entry.draft),
    };
    await interaction.deferUpdate();
    await send(interaction, entry, json);
  };

  const handleModal = async (interaction: ModalSubmitInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (
      parsed?.kind !== "qs" ||
      (parsed.action !== "textModal" && parsed.action !== "declineModal")
    ) {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "modal",
      });
      return;
    }
    const entry = await usableEntry(interaction, {
      table,
      rewriter,
      key: parsed.key,
      kind: "question",
      logger,
    });
    if (entry === undefined) {
      return;
    }
    if (!interaction.isFromMessage()) {
      logger.warn("投稿から開かれていない modal の submit を受け取った。");
      await interaction.reply(ephemeral(RETRY_NOTICE));
      return;
    }
    if (parsed.action === "textModal") {
      const texts = entry.question.questions.map((_, i) =>
        interaction.fields.getTextInputValue(textInputId(i)),
      );
      table.setDraft(parsed.key, setTexts(entry.question, entry.draft, texts));
      await redraw(interaction, entry, parsed.key);
      return;
    }
    const comment = interaction.fields.getTextInputValue(COMMENT_INPUT_ID);
    // 空白だけの理由は付けずに断る。server は空白だけの comment を 400 にする。
    const json: QuestionAnswer =
      comment.trim() === ""
        ? { answer: "decline" }
        : { answer: "decline", comment };
    await interaction.deferUpdate();
    await send(interaction, entry, json);
  };

  const handle: Questions["handle"] = async (interaction) => {
    if (interaction.isButton()) {
      await handleButton(interaction);
    } else if (interaction.isStringSelectMenu()) {
      await handleSelect(interaction);
    } else if (interaction.isModalSubmit()) {
      await handleModal(interaction);
    } else {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": interactionTypeName(
          interaction.type,
        ),
      });
    }
  };

  const { expire, stop } = createOrphanSettlers({
    table,
    rewriter,
    kind: "question",
    expiresAt: (entry) => entry.question.expiresAt,
    logFields: (entry) => ({
      "todaimori.conversation.id": entry.conversationId,
      "todaimori.question.id": entry.question.id,
      "todaimori.question.expires_at": entry.question.expiresAt,
    }),
    label: "質問",
    logger,
    lost: { kind: "lost" },
    stopped: { kind: "stopped" },
  });

  return { onEvent, handle, expire, stop };
}
