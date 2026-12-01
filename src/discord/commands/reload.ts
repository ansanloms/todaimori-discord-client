import { Commands } from "../slash.ts";
import type { Env } from "./env.ts";

export const reload = new Commands<Env>().command(
  "reload",
  "設定を読み直し、定期実行を server と揃え直す。",
  async (c) => {
    const outcome = await c.env.reload();
    switch (outcome.kind) {
      case "busy":
        return c.text("読み直しの最中である。");
      case "load-failed":
        return c.text(
          [
            "設定の読み込みに失敗した。読み直す前の設定のまま動く。",
            outcome.message,
          ].join("\n"),
        );
      case "sync-failed":
        return c.text(
          [
            "設定は読み直したが、定期実行を server と揃えられなかった。",
            ...outcome.notices,
            outcome.message,
          ].join("\n"),
        );
      case "done": {
        const { settings, sync } = outcome;
        return c.text(
          [
            "設定を読み直した。",
            `会話の設定: channel ${settings.conversations.channels.size} 件、thread ${settings.conversations.threads.size} 件`,
            `定期実行: 登録 ${sync.registered} 件、削除 ${sync.removed} 件`,
            ...outcome.notices,
            ...settings.warnings,
            ...sync.errors,
          ].join("\n"),
        );
      }
    }
  },
);
