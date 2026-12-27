import type { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

const NO_RESPONSE = "server の応答が無かった";

const statusText = (status: number | undefined): string =>
  status === undefined ? NO_RESPONSE : `status ${status}`;

export const reset = {
  reset: {
    description: "この場所の会話を消して作り直す。",
    handler: async (c) => {
      // ログは bridge が出す。
      const outcome = await c.env.resetConversation(c.place);
      switch (outcome.kind) {
        case "done":
          return c.text(
            outcome.existed
              ? "会話を消して作り直した。文脈は空である。"
              : "この場所の会話はまだ無かった。新しく作った。",
          );
        case "delete-failed":
          return c.text(
            `会話の削除に失敗した (${statusText(outcome.status)})。`,
          );
        case "recreate-failed":
          return c.text(
            outcome.existed
              ? `文脈は消えたが、会話を作り直せなかった (${statusText(outcome.status)})。会話は次の発言で作られる。`
              : `会話を作れなかった (${statusText(outcome.status)})。会話は次の発言で作られる。`,
          );
      }
    },
  },
} satisfies Commands<Env>;
