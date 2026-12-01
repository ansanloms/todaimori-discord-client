import { createApi } from "./api.ts";
import { createBot } from "./bot.ts";
import { loadConfig } from "./config.ts";
import { subscribeEvents } from "./events.ts";
import type { EventsSubscription } from "./events.ts";

const config = loadConfig(process.env);
const api = createApi(config.serverUrl);
// path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
const eventsUrl = api.events.$url();
console.log(`イベントの購読先: ${eventsUrl.origin}${eventsUrl.pathname}`);
const client = createBot();

// どちらのシグナルでも接続を閉じて終了する。二重に走らないよう、最初の 1 回だけ処理する。
// process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。
let shuttingDown = false;
let subscription: EventsSubscription | undefined;
const shutdown = async () => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  // 購読がまだ無い場合 (login の前後) は client の破棄だけを待つ。
  await Promise.all([subscription?.close(), client.destroy()]);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
try {
  await client.login(config.discordToken);
  // login の完了を待つ間にシグナルが来た場合は、購読を始めない (始めると閉じられずに残る)。
  if (!shuttingDown) {
    subscription = subscribeEvents({
      url: eventsUrl.toString(),
      handler: {
        onOpen: () => {
          console.log("イベントを購読した。");
        },
        onEvent: (event) => {
          console.log(`イベントを受け取った: ${event.type}`);
        },
      },
    });
  }
} catch (error) {
  console.error("Discord へのログインに失敗した。", error);
  process.exitCode = 1;
}
