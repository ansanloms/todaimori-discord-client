import { Commands } from "../slash.ts";
import { isSchedulerName } from "../../settings/schedulerId.ts";
import type { Env } from "./env.ts";

export const task = new Commands<Env>()
  .command("list", "この client の task を一覧する。", async (c) => {
    const names = c.env.listTasks().map((t) => t.name);
    if (names.length === 0) {
      return c.text("この client の task は無い。");
    }
    return c.text(
      [
        `task は ${names.length} 件ある。`,
        ...names.map((n) => `- \`${n}\``),
      ].join("\n"),
    );
  })
  .command(
    "run",
    "この場所で task を 1 回流す。",
    [
      {
        name: "name",
        description: "task の名前。",
        candidates: (env) =>
          env
            .listTasks()
            .map(({ name, description }) => ({ value: name, description })),
      },
    ],
    async (c) => {
      const name = c.option("name");
      if (!isSchedulerName(name)) {
        return c.text("名前が不正である。");
      }
      const result = await c.env.runTask(name, c.place);
      switch (result.kind) {
        case "ok":
          return c.text(`task \`${name}\` をこの場所で始めた。`);
        case "unknown":
          return c.text(`task \`${name}\` は無い。`);
        case "place":
          return c.text(`この場所には流せない。${result.reason}`);
        case "config":
          return c.text(`task \`${name}\` を始められない。${result.reason}`);
        case "send":
          return c.text(`task \`${name}\` の送信に失敗した。${result.reason}`);
      }
    },
  );
