import { Commands, slashCommand } from "../slash.ts";
import type { Env } from "./env.ts";
import { scheduler } from "./scheduler.ts";
import { task } from "./task.ts";
import { reset } from "./reset.ts";
import { status } from "./status.ts";
import { restart } from "./restart.ts";
import { stop } from "./stop.ts";
import { voice } from "./voice.ts";

const app = new Commands<Env>()
  .route(stop)
  .route(restart)
  .route(reset)
  .route(status)
  .route("scheduler", "定期実行を扱う。", scheduler)
  .route("task", "task を扱う。", task)
  .route("voice", "VC を扱う。", voice);

export const todaimori = slashCommand(
  "todaimori",
  "todaimori を操作する。",
  app,
);
