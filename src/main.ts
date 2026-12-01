import { createApi } from "./api.ts";
import { createBot } from "./bot.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
const api = createApi(config.serverUrl);
// path の prefix まで含めて出す。userinfo と query は秘密を含みうるので出さない。
const eventsUrl = api.events.$url();
console.log(`イベントの購読先: ${eventsUrl.origin}${eventsUrl.pathname}`);
const client = createBot();

// どちらのシグナルでも接続を閉じて終了する。二重に走らないよう、最初の 1 回だけ処理する。
// process.exit() は呼ばず、接続が閉じてイベントループが空になるのに任せる。
let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await client.destroy();
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// token はコンストラクタの自動読み取りに頼らず、引数で明示して渡す。
try {
  await client.login(config.discordToken);
} catch (error) {
  console.error("Discord へのログインに失敗した。", error);
  process.exitCode = 1;
}
