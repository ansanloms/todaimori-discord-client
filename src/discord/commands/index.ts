import { Commands, slashCommand } from "../slash.ts";
import type { Env } from "./env.ts";
import { reload } from "./reload.ts";
import { scheduler } from "./scheduler.ts";
import { reset } from "./reset.ts";
import { status } from "./status.ts";
import { stop } from "./stop.ts";

const app = new Commands<Env>()
  .route(stop)
  .route(reset)
  .route(reload)
  .route(status)
  .route("scheduler", "定期実行を扱う。", scheduler);

export const todaimori = slashCommand(
  "todaimori",
  "todaimori を操作する。",
  app,
);
