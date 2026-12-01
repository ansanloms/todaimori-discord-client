import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { MessageActionRowComponentBuilder } from "discord.js";
import type { Question } from "../server/state.ts";
import { buildCustomId } from "./customId.ts";
import type { Draft } from "./pending.ts";
import {
  CONTENT_LIMIT,
  INVALID_NOTICE,
  LOST_NOTICE,
  STOPPED_NOTICE,
  deadlineLine,
  escapeCodeFence,
  truncate,
} from "./text.ts";

// 複数選択の select の min_values。メッセージ上で 0 が効かなければ 1 にする。
export const MULTI_MIN_VALUES = 0;

export const TEXT_MODAL_TITLE = "自由入力";
export const DECLINE_MODAL_TITLE = "断る";
// 断る理由を受ける text input の custom_id。
export const COMMENT_INPUT_ID = "comment";
// 自由入力の modal の text input の custom_id。問いの位置を付ける。
export const textInputId = (index: number) => `q${index}`;

const HEADER_LIMIT = 100;
const LABEL_LIMIT = 100;
const DESCRIPTION_LIMIT = 100;
const PLACEHOLDER_LIMIT = 150;
const ANSWER_TEXT_LIMIT = 200;
const MODAL_LABEL_LIMIT = 45;
const MODAL_DESCRIPTION_LIMIT = 100;
const COMMENT_LIMIT = 500;
const EMPTY_LABEL = "(空)";

export type QuestionOutcome =
  | { kind: "resolved"; answers: { labels?: string[]; text?: string }[] }
  | {
      kind: "rejected";
      reason: "declined" | "expired" | "cancelled";
      comment?: string;
    }
  // 404 を受けた、または古い投稿。
  | { kind: "invalid" }
  // client を止めるために、待ちの投稿を閉じる。
  | { kind: "stopped" }
  // 期限 + 猶予を過ぎても終了のイベントが届かず、結果が分からない。
  | { kind: "lost" };

type Answer = { labels: string[]; text: string };

const oneLine = (value: string) => value.replace(/\r?\n|\r/g, " ");

// 問いの見出し。`Q<n>. <header>`。
function questionTitle(index: number, header: string, limit: number): string {
  return truncate(`Q${index + 1}. ${oneLine(header)}`, limit);
}

// 本文に出す問いの見出し。本文は markdown として描かれるので、header の ``` で後ろが呑まれないよう escape してから切る。
function titleLine(index: number, header: string): string {
  return truncate(
    `Q${index + 1}. ${escapeCodeFence(oneLine(header))}`,
    HEADER_LIMIT,
  );
}

// 答えの表示。選んだ label と入れた文。無ければ「未回答」。
function answerLines(answer: Answer): string[] {
  const lines: string[] = [];
  if (answer.labels.length > 0) {
    const labels = answer.labels
      .map((label) => truncate(escapeCodeFence(oneLine(label)), LABEL_LIMIT))
      .join("、");
    lines.push(`選択: ${labels}`);
  }
  if (answer.text !== "") {
    lines.push(
      `入力: ${truncate(escapeCodeFence(answer.text), ANSWER_TEXT_LIMIT)}`,
    );
  }
  return lines.length > 0 ? lines : ["未回答"];
}

function draftAnswer(question: Question, draft: Draft, index: number): Answer {
  const item = question.questions[index];
  const entry = draft[index] ?? { selected: [], text: "" };
  const labels = entry.selected
    .map((position) => item?.options[position]?.label)
    .filter((label): label is string => label !== undefined);
  return { labels: [...new Set(labels)], text: entry.text };
}

export function questionContent(question: Question, draft: Draft): string {
  const heading = ["質問がある"];
  const deadline = deadlineLine(question.expiresAt);
  if (deadline !== undefined) {
    heading.push(deadline);
  }
  const head = `${heading.join("\n")}\n`;
  const count = question.questions.length;
  // 見出しを除いた残りを問いの件数で等分する。区切りの空行は件数分見込む。
  const share = Math.floor((CONTENT_LIMIT - head.length - count * 2) / count);
  const blocks = question.questions.map((item, i) => {
    const title = titleLine(i, item.header);
    const answer = answerLines(draftAnswer(question, draft, i)).join("\n");
    // header と答えの表示を先に確保し、残りで question を切る。
    const room = share - title.length - answer.length - 2;
    const body = truncate(escapeCodeFence(item.question), Math.max(0, room));
    return [title, body, answer].filter((line) => line !== "").join("\n");
  });
  return truncate(`${head}\n${blocks.join("\n\n")}`, CONTENT_LIMIT);
}

export function questionComponents(
  key: string,
  question: Question,
  draft: Draft,
): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const rows = question.questions.map((item, i) => {
    const selected = draft[i]?.selected ?? [];
    const menu = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ kind: "qs", key, action: "sel", index: i }))
      .setPlaceholder(questionTitle(i, item.header, PLACEHOLDER_LIMIT))
      .addOptions(
        item.options.map((option, position) => {
          const built = new StringSelectMenuOptionBuilder()
            .setLabel(truncate(option.label, LABEL_LIMIT) || EMPTY_LABEL)
            .setValue(String(position))
            .setDefault(selected.includes(position));
          if (option.description !== "") {
            built.setDescription(
              truncate(option.description, DESCRIPTION_LIMIT),
            );
          }
          return built;
        }),
      );
    if (item.multiSelect) {
      menu.setMinValues(MULTI_MIN_VALUES).setMaxValues(item.options.length);
    } else {
      menu.setMinValues(1).setMaxValues(1);
    }
    return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      menu,
    );
  });
  const button = (action: "send" | "text" | "decline") =>
    new ButtonBuilder().setCustomId(buildCustomId({ kind: "qs", key, action }));
  rows.push(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      button("send").setLabel("送信").setStyle(ButtonStyle.Success),
      button("text").setLabel("自由入力").setStyle(ButtonStyle.Secondary),
      button("decline").setLabel("断る").setStyle(ButtonStyle.Danger),
    ),
  );
  return rows;
}

export function textModal(
  key: string,
  question: Question,
  draft: Draft,
): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(buildCustomId({ kind: "qs", key, action: "textModal" }))
    .setTitle(TEXT_MODAL_TITLE);
  question.questions.forEach((item, i) => {
    const input = new TextInputBuilder()
      .setCustomId(textInputId(i))
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(false);
    const text = draft[i]?.text ?? "";
    if (text !== "") {
      input.setValue(text);
    }
    const label = new LabelBuilder()
      .setLabel(questionTitle(i, item.header, MODAL_LABEL_LIMIT))
      .setTextInputComponent(input);
    const description = truncate(
      oneLine(item.question),
      MODAL_DESCRIPTION_LIMIT,
    );
    if (description !== "") {
      label.setDescription(description);
    }
    modal.addLabelComponents(label);
  });
  return modal;
}

export function declineModal(key: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(buildCustomId({ kind: "qs", key, action: "declineModal" }))
    .setTitle(DECLINE_MODAL_TITLE)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("断る理由 (任意)")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(COMMENT_INPUT_ID)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false),
        ),
    );
}

// 解決・拒否・無効・停止の後に投稿へ書く本文。先頭に見出しと各問いの header を残す。
export function questionResultContent(
  question: Question,
  outcome: QuestionOutcome,
): string {
  const headers = question.questions.map((item, i) =>
    titleLine(i, item.header),
  );
  const heading = "質問があった";
  switch (outcome.kind) {
    case "resolved": {
      const blocks = question.questions.map((_, i) => {
        const answer = outcome.answers[i] ?? {};
        const lines = answerLines({
          labels: answer.labels ?? [],
          text: answer.text ?? "",
        });
        return [headers[i], ...lines].join("\n");
      });
      return truncate(
        `${heading}\n答えた。\n${blocks.join("\n")}`,
        CONTENT_LIMIT,
      );
    }
    case "invalid":
      return truncate(
        `${heading}\n${headers.join("\n")}\n${INVALID_NOTICE}`,
        CONTENT_LIMIT,
      );
    case "stopped":
      return truncate(
        `${heading}\n${headers.join("\n")}\n${STOPPED_NOTICE}`,
        CONTENT_LIMIT,
      );
    case "lost":
      return truncate(
        `${heading}\n${headers.join("\n")}\n${LOST_NOTICE}`,
        CONTENT_LIMIT,
      );
    case "rejected": {
      const list = `${heading}\n${headers.join("\n")}`;
      if (outcome.reason === "expired") {
        return truncate(`${list}\n期限が切れた。`, CONTENT_LIMIT);
      }
      if (outcome.reason === "cancelled") {
        return truncate(`${list}\n打ち切られた。`, CONTENT_LIMIT);
      }
      const base = `${list}\n断った。`;
      if (outcome.comment === undefined || outcome.comment.trim() === "") {
        return truncate(base, CONTENT_LIMIT);
      }
      return truncate(
        `${base}\n理由: ${truncate(escapeCodeFence(outcome.comment), COMMENT_LIMIT)}`,
        CONTENT_LIMIT,
      );
    }
  }
}
