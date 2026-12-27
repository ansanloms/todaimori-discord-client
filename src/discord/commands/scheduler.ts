import type { Commands } from "../slash.ts";
import { isSchedulerName } from "../../settings/schedulerId.ts";
import { schedulerId } from "../../settings/resolve.ts";
import type { Env } from "./env.ts";

export const scheduler = {
  "scheduler list": {
    description: "この client の定期実行を一覧する。",
    handler: async (c) => {
      const { status, items } = await c.env.listSchedulers();
      if (status !== 200) {
        c.env.logger.error("定期実行の一覧の取得に失敗した。", {
          "http.response.status_code": status,
        });
        return c.text(`定期実行の一覧を取得できなかった (status ${status})。`);
      }
      // 別の client の定義 (接頭辞が違う) は出さない。
      const owned = `${c.env.idPrefix}:`;
      const lines = items
        .filter((item) => item.id.startsWith(owned))
        .map(
          (item) =>
            `- \`${item.id.slice(owned.length)}\` \`${item.schedule}\` (${item.once ? "1 回限り" : "繰り返し"})`,
        );
      if (lines.length === 0) {
        return c.text("この client の定期実行は無い。");
      }
      return c.text(
        [`定期実行は ${lines.length} 件ある。`, ...lines].join("\n"),
      );
    },
  },
  "scheduler trigger": {
    description: "定期実行を今すぐ 1 回発火する。",
    option: {
      name: "name",
      description: "定期実行の名前 (接頭辞を除く)。",
      candidates: (env) =>
        env
          .listLocalSchedulers()
          .map(({ name, description }) => ({ value: name, description })),
    },
    handler: async (c, name) => {
      if (!isSchedulerName(name)) {
        return c.text("名前が不正である。");
      }
      const id = schedulerId(c.env.idPrefix, name);
      const status = await c.env.triggerScheduler(id);
      if (status === 204) {
        return c.text(`定期実行 \`${name}\` を発火した。`);
      }
      if (status === 404) {
        return c.text(`定期実行 \`${name}\` は無い。`);
      }
      if (status === 400) {
        return c.text("名前が不正である (status 400)。");
      }
      c.env.logger.error("定期実行の発火に失敗した。", {
        "http.response.status_code": status,
        "todaimori.scheduler.id": id,
      });
      return c.text(`発火に失敗した (status ${status})。`);
    },
  },
} satisfies Commands<Env>;
