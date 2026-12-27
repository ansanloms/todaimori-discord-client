import { slashCommand } from "../slash.ts";
import { scheduler } from "./scheduler.ts";
import { task } from "./task.ts";
import { reset } from "./reset.ts";
import { status } from "./status.ts";
import { restart } from "./restart.ts";
import { stop } from "./stop.ts";
import { voice } from "./voice.ts";

export const todaimori = slashCommand(
  "todaimori",
  "todaimori を操作する。",
  [stop, restart, reset, status, scheduler, task, voice],
  {
    scheduler: "定期実行を扱う。",
    task: "task を扱う。",
    voice: "VC を扱う。",
  },
);
