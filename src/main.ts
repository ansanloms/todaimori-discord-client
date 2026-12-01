import { createApi } from "./api.ts";
import { createBot } from "./bot.ts";
import { loadConfig } from "./config.ts";
import { subscribeEvents } from "./events.ts";
import { createLifecycle } from "./lifecycle.ts";
import { loadSettings } from "./settings.ts";

const config = loadConfig(process.env);
const settings = await loadSettings(config.configDir, config.idPrefix);
for (const warning of settings.warnings) {
  console.warn(warning);
}
console.log(
  `設定を読み込んだ: チャンネル ${settings.conversations.channels.size} 件、スレッド ${settings.conversations.threads.size} 件、定期実行 ${settings.schedulers.definitions.size} 件`,
);
const api = createApi(config.serverUrl);
// path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
const eventsUrl = api.events.$url();
console.log(`イベントの購読先: ${eventsUrl.origin}${eventsUrl.pathname}`);
const client = createBot();

const lifecycle = createLifecycle({
  // token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
  login: async () => {
    await client.login(config.discordToken);
  },
  subscribe: () =>
    subscribeEvents({
      url: eventsUrl.toString(),
      handler: {
        onOpen: () => {
          console.log("イベントを購読した。");
        },
        onEvent: (event) => {
          console.log(`イベントを受け取った: ${event.type}`);
        },
      },
    }),
  destroy: () => client.destroy(),
});

// どちらのシグナルでも接続を閉じて終了する。二重に走らないことと、login の決着を待つことは lifecycle が持つ。
// process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。
// 終了処理の失敗は handler の中で受け、未処理の rejection でプロセスを落とさない。
const onSignal = () => {
  lifecycle.shutdown().catch((error: unknown) => {
    console.error("終了処理に失敗した。", error);
    process.exitCode = 1;
  });
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);

try {
  await lifecycle.start();
} catch (error) {
  console.error("Discord へのログインに失敗した。", error);
  process.exitCode = 1;
}
