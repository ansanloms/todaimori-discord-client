import { Commands, slashCommand } from "../slash.ts";
import type { Env } from "./env.ts";
import { stop } from "./stop.ts";

const app = new Commands<Env>().route(stop);

export const todaimori = slashCommand(
  "todaimori",
  "todaimori を操作する。",
  app,
);
