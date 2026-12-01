import { MessageFlags } from "discord.js";
import type {
  ButtonInteraction,
  Interaction,
  ModalSubmitInteraction,
} from "discord.js";
import type { ServerEvent } from "@ansanloms/todaimori-server";
import type { Logger } from "../logger.ts";
import type { AnswerApi, ApprovalAnswer } from "../server/answers.ts";
import {
  REASON_INPUT_ID,
  approvalComponents,
  approvalContent,
  approvalResultContent,
  reasonModal,
  staleContent,
} from "./approvalView.ts";
import type { ApprovalOutcome } from "./approvalView.ts";
import { parseCustomId } from "./customId.ts";
import { interactionTypeName } from "./interactions.ts";
import type { PendingEntry, PendingTable } from "./pending.ts";
import type { Poster } from "./post.ts";
import { routeConversation } from "./route.ts";

export type ApprovalsOptions = {
  idPrefix: string;
  poster: Pick<Poster, "run">;
  table: PendingTable;
  answers: AnswerApi;
  logger: Logger;
};

export type Approvals = {
  // 同期で返す。投稿と書き換えは会話ごとに順に、裏で行う。例外は投げない。
  onEvent(event: ServerEvent, state: { duplicate: boolean }): void;
  // ボタンと modal の submit を扱う。応答の失敗は呼び出し側 (入口) が受ける。
  handle(interaction: Interaction): Promise<void>;
};

const STALE_NOTICE = "この投稿は無効になった。新しい投稿が別にありうる。";
const NOT_FOUND_NOTICE = "既に答えが出たか、期限が切れたか、打ち切られた。";
const REJECTED_NOTICE = "送れなかった。";
const RETRY_NOTICE = "送れなかった。もう一度押す。";
const BLANK_REASON_NOTICE = "理由が空白だけなので送らない。";

export function createApprovals(options: ApprovalsOptions): Approvals {
  const { idPrefix, poster, table, answers, logger } = options;

  // 解決のイベントを受けた項目の鍵。同期で印を付け、遅れて走る「無効」の書き換えが結果の表示を上書きしないようにする。
  const settled = new Set<string>();

  // 投稿を書き換える。結果の表示なら成否に関わらず項目を消す。
  // 「無効」(404) は項目を残す。後から解決のイベントが届けば結果の表示で上書きするため。
  // 待ち行列の順で走るので、投稿の完了より先に解決が届いても投稿の後になる。
  const rewrite = (key: string, outcome: ApprovalOutcome) => {
    const entry = table.get(key);
    if (entry === undefined) {
      return;
    }
    const invalid = outcome.kind === "invalid";
    if (invalid && settled.has(key)) {
      return;
    }
    if (!invalid) {
      settled.add(key);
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
        if (invalid && settled.has(key)) {
          // 解決のイベントを受けた後なので、結果の表示を「無効」で潰さない。
          return;
        }
        await channel.edit(current.messageId, {
          content: approvalResultContent(current.approval, outcome),
          components: [],
        });
      })
      .then(
        () => {
          if (!invalid) {
            settled.delete(key);
            table.delete(key);
          }
        },
        (error: unknown) => {
          logger.error("投稿の書き換えの後始末に失敗した。", { err: error });
        },
      );
  };

  const onRequested = (
    approval: Extract<ServerEvent, { type: "approval.requested" }>["approval"],
    duplicate: boolean,
  ) => {
    const conversationId = approval.conversation.id;
    const route = routeConversation(idPrefix, conversationId);
    if (route.kind === "foreign" || route.kind === "scheduler") {
      logger.debug("対象外の会話の承認を捨てた。", {
        "todaimori.conversation.id": conversationId,
        "todaimori.conversation.route": route.kind,
      });
      return;
    }
    if (route.kind === "invalid") {
      logger.warn("会話 ID から承認の投稿先を決められない。", {
        "todaimori.conversation.id": conversationId,
      });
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
      channelId: route.channelId,
    });
    poster
      .run(conversationId, route.channelId, async (channel) => {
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
          rewrite(entry.key, { kind: "resolved" });
        } else {
          rewrite(entry.key, {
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

  const ephemeral = (content: string) => ({
    content,
    flags: MessageFlags.Ephemeral as const,
  });

  // 鍵が対応表に無い、または別の投稿の鍵。部品を外して無効にし、新しい投稿が別にありうることを伝える。
  const handleStale = async (
    interaction: ButtonInteraction | ModalSubmitInteraction,
  ) => {
    logger.debug("対応表に無い投稿の操作を無効として片付ける。");
    if (interaction.isButton() || interaction.isFromMessage()) {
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
      return;
    }
    await interaction.reply(ephemeral(STALE_NOTICE));
  };

  // deferUpdate 済みの interaction から答えを送り、結果を利用者へ知らせる。
  const send = async (
    interaction: ButtonInteraction | ModalSubmitInteraction,
    entry: PendingEntry,
    json: ApprovalAnswer,
  ) => {
    const context = {
      "todaimori.conversation.id": entry.conversationId,
      "todaimori.approval.id": entry.approval.id,
      "todaimori.approval.answer": json.answer,
    };
    let result: { status: number; detail?: string };
    try {
      result = await answers.answerApproval(entry.approval.id, json);
    } catch (error) {
      logger.error("承認の答えを server へ送れなかった。", {
        ...context,
        err: error,
      });
      await interaction.followUp(ephemeral(RETRY_NOTICE));
      return;
    }
    if (result.status === 204) {
      // 投稿の書き換えは解決のイベントに任せる。
      logger.debug("承認の答えを送った。", {
        ...context,
        "todaimori.approval.comment":
          json.answer === "deny" ? json.comment : undefined,
      });
      return;
    }
    if (result.status === 404) {
      logger.debug("承認の答えが 404 だった。", context);
      await interaction.followUp(ephemeral(NOT_FOUND_NOTICE));
      rewrite(entry.key, { kind: "invalid" });
      return;
    }
    logger.error("server が承認の答えを受け付けなかった。", {
      ...context,
      "http.response.status_code": result.status,
      "todaimori.failure.detail": result.detail,
    });
    if (json.answer === "deny" && json.comment !== undefined) {
      logger.debug("受け付けられなかった答えの理由。", {
        "todaimori.approval.id": entry.approval.id,
        "todaimori.approval.comment": json.comment,
      });
    }
    await interaction.followUp(
      ephemeral(result.status === 400 ? REJECTED_NOTICE : RETRY_NOTICE),
    );
  };

  const handleButton = async (interaction: ButtonInteraction) => {
    const parsed = parseCustomId(interaction.customId);
    if (parsed === undefined || parsed.action === "reasonModal") {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "button",
      });
      return;
    }
    const entry = table.get(parsed.key);
    // 再起動の前の投稿の鍵が衝突しても答えないよう、投稿の ID も照合する。
    if (
      entry === undefined ||
      entry.kind !== "approval" ||
      entry.messageId !== interaction.message.id
    ) {
      await handleStale(interaction);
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
    if (parsed === undefined || parsed.action !== "reasonModal") {
      logger.warn("対応する処理が無い interaction を受け取った。", {
        "todaimori.discord.interaction.type": "modal",
      });
      return;
    }
    const entry = table.get(parsed.key);
    if (
      entry === undefined ||
      entry.kind !== "approval" ||
      (interaction.isFromMessage() &&
        entry.messageId !== interaction.message.id)
    ) {
      await handleStale(interaction);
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

  return { onEvent, handle };
}
