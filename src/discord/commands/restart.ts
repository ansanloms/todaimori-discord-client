import type { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

export const restart = {
  restart: {
    description:
      "client を再起動する (docker の restart policy を前提とする)。",
    handler: async (c) => c.text("再起動する。", { after: c.env.restart }),
  },
} satisfies Commands<Env>;
