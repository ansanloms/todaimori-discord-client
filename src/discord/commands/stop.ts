import type { Commands } from "../slash.ts";
import { conversationId } from "../../settings/resolve.ts";
import type { Env } from "./env.ts";

export const stop = {
  stop: {
    description: "この場所の会話の実行を止める。",
    handler: async (c) => {
      const id = conversationId(c.env.idPrefix, c.place);
      const status = await c.env.stopConversation(id);
      if (status === 204) {
        return c.text("実行を止めた。");
      }
      if (status === 404) {
        return c.text("この場所の会話はまだ無い。");
      }
      c.env.logger.error("会話の停止に失敗した。", {
        "http.response.status_code": status,
        "todaimori.conversation.id": id,
      });
      return c.text(`停止に失敗した (status ${status})。`);
    },
  },
} satisfies Commands<Env>;
