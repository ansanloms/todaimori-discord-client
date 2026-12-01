import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { MessageActionRowComponentBuilder } from "discord.js";
import type { Approval } from "../server/state.ts";
import { buildCustomId } from "./customId.ts";
import {
  CONTENT_LIMIT,
  INVALID_NOTICE,
  LOST_NOTICE,
  STOPPED_NOTICE,
  deadlineLine,
  escapeCodeFence,
  inline,
  truncate,
} from "./text.ts";

const TOOL_NAME_LIMIT = 100;
const DESCRIPTION_LIMIT = 500;
const RULES_LIMIT = 300;

const RULES_NOTICE =
  "常に許可すると次の規則を覚える。規則は server 全体に効き、取り消せない。";

export const REASON_MODAL_TITLE = "理由を付けて拒否";
// 理由を受ける text input の custom_id。
export const REASON_INPUT_ID = "comment";

export type ApprovalOutcome =
  | { kind: "resolved" }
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

function heading(approval: Approval, verb: string): string {
  return `${verb}: ${inline(truncate(approval.toolName, TOOL_NAME_LIMIT))}`;
}

// 規則の列。budget を超える分は載せず、省いたら注記を足す。インラインコードを途中で切らない。
function rulesBlock(rules: string[]): string {
  const lines: string[] = [];
  let used = 0;
  let cut = false;
  for (const rule of rules) {
    // 区切りの改行 1 文字と、前後の ` の 2 文字。
    const room = RULES_LIMIT - used - 1 - 2;
    if (room < 1) {
      cut = true;
      break;
    }
    const shown = truncate(rule, room);
    if (shown.length < rule.length) {
      cut = true;
    }
    const line = inline(shown);
    lines.push(line);
    used += line.length + 1;
    if (cut) {
      break;
    }
  }
  const omitted = cut ? "\n(規則の一部を省略)" : "";
  return `${RULES_NOTICE}\n${lines.join("\n")}${omitted}`;
}

export function approvalContent(approval: Approval): string {
  const parts: string[] = [heading(approval, "承認を求めている")];

  const deadline = deadlineLine(approval.expiresAt);
  if (deadline !== undefined) {
    parts.push(deadline);
  }
  if (approval.description !== undefined && approval.description !== "") {
    // 切り詰めで ` の並びが割れても 3 連にならないよう、先に escape してから切る。
    parts.push(
      truncate(escapeCodeFence(approval.description), DESCRIPTION_LIMIT),
    );
  }
  if (approval.rules !== undefined && approval.rules.length > 0) {
    parts.push(rulesBlock(approval.rules));
  }

  const head = `${parts.join("\n")}\n`;
  const json = escapeCodeFence(JSON.stringify(approval.input, null, 2));
  const wrap = (body: string) => `\`\`\`json\n${body}\n\`\`\``;

  const whole = head + wrap(json);
  if (whole.length <= CONTENT_LIMIT) {
    return whole;
  }
  // 省略の注記の桁は、最大の桁数で見積もる。
  const noticeLength = `\n(残り ${json.length} 文字を省略)`.length;
  const room = CONTENT_LIMIT - head.length - wrap("").length - noticeLength;
  const shown = truncate(json, Math.max(0, room));
  return `${head}${wrap(shown)}\n(残り ${json.length - shown.length} 文字を省略)`;
}

export function approvalComponents(
  key: string,
  approval: Approval,
): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const button = (action: "allow" | "always" | "deny" | "reason") =>
    new ButtonBuilder().setCustomId(buildCustomId({ kind: "ap", key, action }));
  const buttons: ButtonBuilder[] = [
    button("allow").setLabel("許可").setStyle(ButtonStyle.Success),
  ];
  if (approval.rules !== undefined && approval.rules.length > 0) {
    buttons.push(
      button("always").setLabel("常に許可").setStyle(ButtonStyle.Primary),
    );
  }
  buttons.push(
    button("deny").setLabel("拒否").setStyle(ButtonStyle.Danger),
    button("reason")
      .setLabel("理由を付けて拒否")
      .setStyle(ButtonStyle.Secondary),
  );
  return [
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      ...buttons,
    ),
  ];
}

export function reasonModal(key: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(buildCustomId({ kind: "ap", key, action: "reasonModal" }))
    .setTitle(REASON_MODAL_TITLE)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("拒否の理由")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(REASON_INPUT_ID)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true),
        ),
    );
}

// 解決・拒否・無効・停止の後に投稿へ書く本文。先頭に元の見出しを残す。
export function approvalResultContent(
  approval: Approval,
  outcome: ApprovalOutcome,
): string {
  const head = heading(approval, "承認を求めていた");
  switch (outcome.kind) {
    case "resolved":
      return truncate(`${head}\n許可された。`, CONTENT_LIMIT);
    case "invalid":
      return truncate(`${head}\n${INVALID_NOTICE}`, CONTENT_LIMIT);
    case "stopped":
      return truncate(`${head}\n${STOPPED_NOTICE}`, CONTENT_LIMIT);
    case "lost":
      return truncate(`${head}\n${LOST_NOTICE}`, CONTENT_LIMIT);
    case "rejected": {
      if (outcome.reason === "expired") {
        return truncate(`${head}\n期限が切れた。`, CONTENT_LIMIT);
      }
      if (outcome.reason === "cancelled") {
        return truncate(`${head}\n打ち切られた。`, CONTENT_LIMIT);
      }
      const base = `${head}\n拒否された。`;
      if (outcome.comment === undefined || outcome.comment.trim() === "") {
        return truncate(base, CONTENT_LIMIT);
      }
      return truncate(`${base}\n理由: ${outcome.comment}`, CONTENT_LIMIT);
    }
  }
}
