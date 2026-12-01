import { Commands, slashCommand } from "../slash.ts";
import type { Env } from "./env.ts";
import { reload } from "./reload.ts";
import { stop } from "./stop.ts";

const app = new Commands<Env>().route(stop).route(reload);

export const todaimori = slashCommand(
  "todaimori",
  "todaimori を操作する。",
  app,
);
