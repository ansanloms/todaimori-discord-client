import type {
  ButtonInteraction,
  Interaction,
  ModalSubmitInteraction,
} from "discord.js";
import type { ServerEvent } from "../server/events.ts";
import type { Logger } from "../logger.ts";
import type { AnswerApi, ApprovalAnswer } from "../server/answers.ts";
import {
  REASON_INPUT_ID,
  approvalComponents,
  approvalContent,
  approvalResultContent,
  reasonModal,
} from "./approvalView.ts";
import type { ApprovalOutcome } from "./approvalView.ts";
import { parseCustomId } from "./customId.ts";
import { interactionTypeName } from "./interactions.ts";
import type { PendingEntry, PendingTable } from "./pending.ts";
import {
  NO_CHANNEL_APPROVAL_COMMENT,
  createOrphanSettlers,
  createRewriter,
  RETRY_NOTICE,
  ephemeral,
  reportAnswer,
  usableEntry,
} from "./pendingPost.ts";
import type { InvalidOutcome } from "./pendingPost.ts";
import type { Poster } from "./post.ts";
import { channelIdOrSkip, routeConversation } from "./route.ts";
import type { SchedulerChannelResolver } from "./route.ts";

export type ApprovalsOptions = {
  idPrefix: string;
  poster: Pick<Poster, "run">;
  table: PendingTable;
  answers: Pick<AnswerApi, "answerApproval">;
  logger: Logger;
  // 定期実行の一時的な会話の投稿先を引く。
  // 投稿先の無い定期実行の承認は、待たせずに自動で拒否する。
  schedulerChannel?: SchedulerChannelResolver;
};

export type Approvals = {
  // 同期で返す。投稿と書き換えは会話ごとに順に、裏で行う。例外は投げない。
  onEvent(event: ServerEvent, state: { duplicate: boolean }): void;
  // ボタンと modal の submit を扱う。応答の失敗は呼び出し側 (入口) が受ける。
  handle(interaction: Interaction): Promise<void>;
  // 期限 + 猶予を過ぎても終了のイベントが届かない投稿を「期限を過ぎた。結果は受け取れなかった。」に書き換える。
  expire(now: Temporal.Instant): void;
  // 待ちの投稿をすべて「client を止めた」旨に書き換える。poster を閉じる前に呼ぶ。
  stop(): void;
};

const BLANK_REASON_NOTICE = "理由が空白だけなので送らない。";

export function createApprovals(options: ApprovalsOptions): Approvals {
  const { idPrefix, poster, table, answers, logger, schedulerChannel } =
    options;

  const rewriter = createRewriter<Exclude<ApprovalOutcome, InvalidOutcome>>({
    poster,
    table,
    logger,
    render: (entry, outcome) =>
      entry.kind === "approval"
        ? approvalResultContent(entry.approval, outcome)
        : undefined,
  });

  // 投稿先の無い会話の承認を拒否する。失敗してもログに残すだけで、投げない。
  const autoDeny = (approvalId: string, conversationId: string): void => {
    const fields = {
      "todaimori.conversation.id": conversationId,
      "todaimori.approval.id": approvalId,
    };
    answers
      .answerApproval(approvalId, {
        answer: "deny",
        comment: NO_CHANNEL_APPROVAL_COMMENT,
      })
      .then(
        (result) => {
          if (result.status === 204) {
            logger.info("投稿先の無い定期実行の承認を拒否した。", fields);
          } else {
            logger.warn("投稿先の無い定期実行の承認を拒否できなかった。", {
              ...fields,
              "http.response.status_code": result.status,
            });
          }
        },
        (error: unknown) => {
          logger.error("投稿先の無い定期実行の承認を拒否できなかった。", {
            ...fields,
            err: error,
          });
        },
      );
  };

  const onRequested = (
    approval: Extract<ServerEvent, { type: "approval.requested" }>["approval"],
    duplicate: boolean,
  ) => {
    const conversationId = approval.conversation.id;
    // 再現の承認も server では待ちのままなので、投稿先が無ければ同じく拒否する。
    if (
      routeConversation(idPrefix, conversationId, schedulerChannel).kind ===
      "scheduler"
    ) {
      autoDeny(approval.id, conversationId);
      return;
    }
    const channelId = channelIdOrSkip(
      logger,
      idPrefix,
      conversationId,
      {
        dropped: "対象外の会話の承認を捨てた。",
        invalid: "会話 ID から承認の投稿先を決められない。",
      },
      schedulerChannel,
    );
    if (channelId === undefined) {
      return;
    }
    if (duplicate) {
      logger.debug("再現の承認なので投稿しない。", {
        "todaimori.conversation.id": conversationId,
        "todaimori.approval.id": approval.id,
      });
      return;
    }
    logger.debug("承認を受け取った。", {
      "todaimori.conversation.id": conversationId,
      "todaimori.approval.id": approval.id,
      "todaimori.approval.tool_name": approval.toolName,
      // input は object なので、JSON の文字列にして載せる。
      "todaimori.approval.input": JSON.stringify(approval.input),
    });
    const key = table.add({
      kind: "approval",
      approval,
      conversationId,
      channelId,
    });
    poster
      .run(conversationId, channelId, async (channel) => {
        const messageId = await channel.post({
          content: approvalContent(approval),
          components: approvalComponents(key, approval),
        });
        table.setMessageId(key, messageId);
        logger.debug("承認を投稿した。", {
          "todaimori.conversation.id": conversationId,
          "todaimori.approval.id": approval.id,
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
          logger.error("承認の投稿の後始末に失敗した。", { err: error });
        },
      );
  };

  const onEvent: Approvals["onEvent"] = (event, state) => {
    try {
      if (event.type === "approval.requested") {
        onRequested(event.approval, state.duplicate);
        return;
      }
      if (
        event.type === "approval.resolved" ||
        event.type === "approval.rejected"
      ) {
        const entry = table.findByServerId("approval", event.approval.id);
        if (entry === undefined) {
          logger.debug("投稿していない承認の解決を無視した。", {
            "todaimori.approval.id": event.approval.id,
          });
          return;
        }
        if (event.type === "approval.resolved") {
          rewriter.settle(entry.key, { kind: "resolved" });
        } else {
          rewriter.settle(entry.key, {
            kind: "rejected",
            reason: event.reason,
            comment: event.comment,
          });
        }
      }
    } catch (error) {
      logger.error("承認のイベントの処理に失敗した。", {
        err: error,
        "todaimori.event.type": event.type,
      });
    }
  };

  // deferUpdate 済みの interaction から答えを送り、結果を利用者へ知らせる。
  const send = (
    interaction: ButtonInteraction | ModalSubmitInteraction,
    entry: Extract<PendingEntry, { kind: "approval" }>,
    json: ApprovalAnswer,
  ) =>
    reportAnswer(
      interaction,
      () => answers.answerApproval(entry.approval.id, json),
      {
        logger,
        label: "承認",
        fields: {
          "todaimori.conversation.id": entry.conversationId,
          "todaimori.approval.id": entry.approval.id,
          "todaimori.approval.answer": json.answer,
        },
        debugFields:
          json.answer === "deny" && json.comment !== undefined
            ? { "todaimori.approval.comment": json.comment }
            : undefined,
        rejectedDebugMessage: "受け付けられなかった答えの理由。",
        onNotFound: () => rewriter.invalidate(entry.key),
      },
    );

  const handleButton = async (interaction: ButtonInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (
      parsed === undefined ||
      parsed.kind !== "ap" ||
      parsed.action === "reasonModal"
    ) {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "button",
      });
      return;
    }
    const entry = await usableEntry(interaction, {
      table,
      rewriter,
      key: parsed.key,
      kind: "approval",
      logger,
    });
    if (entry === undefined) {
      return;
    }
    if (parsed.action === "reason") {
      // modal は最初の応答として出すしかない。
      await interaction.showModal(reasonModal(parsed.key));
      return;
    }
    await interaction.deferUpdate();
    if (parsed.action === "allow") {
      await send(interaction, entry, { answer: "allow" });
    } else if (parsed.action === "always") {
      await send(interaction, entry, { answer: "allowAlways" });
    } else {
      await send(interaction, entry, { answer: "deny" });
    }
  };

  const handleModal = async (interaction: ModalSubmitInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (
      parsed === undefined ||
      parsed.kind !== "ap" ||
      parsed.action !== "reasonModal"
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
      kind: "approval",
      logger,
    });
    if (entry === undefined) {
      return;
    }
    const comment = interaction.fields.getTextInputValue(REASON_INPUT_ID);
    // 空白だけの comment は server が 400 にする。
    if (comment.trim() === "") {
      await interaction.reply(ephemeral(BLANK_REASON_NOTICE));
      return;
    }
    if (!interaction.isFromMessage()) {
      logger.warn("投稿から開かれていない modal の submit を受け取った。");
      await interaction.reply(ephemeral(RETRY_NOTICE));
      return;
    }
    await interaction.deferUpdate();
    await send(interaction, entry, { answer: "deny", comment });
  };

  const handle: Approvals["handle"] = async (interaction) => {
    if (interaction.isButton()) {
      await handleButton(interaction);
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
    kind: "approval",
    expiresAt: (entry) => entry.approval.expiresAt,
    logFields: (entry) => ({
      "todaimori.conversation.id": entry.conversationId,
      "todaimori.approval.id": entry.approval.id,
      "todaimori.approval.expires_at": entry.approval.expiresAt,
    }),
    label: "承認",
    logger,
    lost: { kind: "lost" },
    stopped: { kind: "stopped" },
  });

  return { onEvent, handle, expire, stop };
}
