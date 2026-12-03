import { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

export const restart = new Commands<Env>().command(
  "restart",
  "client を再起動する (docker の restart policy を前提とする)。",
  async (c) => c.text("再起動する。", { after: c.env.restart }),
);
