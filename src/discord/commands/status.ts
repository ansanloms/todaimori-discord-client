import type { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

const STATE_LABELS = {
  idle: "待機中 (idle)",
  running: "実行中 (running)",
  waiting: "答え待ち (waiting)",
} as const;

export const status = {
  status: {
    description: "この場所の会話の状態と、解決した設定を表示する。",
    handler: async (c) => {
      const s = c.env.conversationStatus(c.place);
      // 値は `` ` `` で囲み、会話 ID の `:` やファイル名の `_` が装飾として解釈されるのを防ぐ。
      const lines = [
        `会話: \`${s.conversationId}\``,
        `状態: ${STATE_LABELS[s.state]}`,
        `承認待ち: ${s.approvalCount} 件、質問待ち: ${s.questionCount} 件`,
        `model: \`${s.model}\``,
        `effort: \`${s.effort}\``,
        ...(s.permissionMode === undefined
          ? []
          : [`permissionMode: \`${s.permissionMode}\``]),
        `trigger: \`${s.trigger}\``,
        "設定のファイル:",
        ...s.files.map((file) => `- \`${file}\``),
      ];
      if (s.restartRequired) {
        lines.push(
          "注意: `trigger: all` の設定があるが、発言の本文を受け取る設定は起動時に決まる。反映には再起動が要る。",
        );
      }
      return c.text(lines.join("\n"));
    },
  },
} satisfies Commands<Env>;
