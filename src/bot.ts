import { Client, Events, GatewayIntentBits } from "discord.js";
import type { Logger } from "./logger.ts";

// Client を作ってイベントを購読する。login は呼び出し側が行う。
export function createBot(logger: Logger): Client {
  // 接続するだけなら Guilds で足りる。privileged intent は使わない。
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, (readyClient) => {
    logger.info("ログインした。", { userTag: readyClient.user.tag });
  });
  client.on(Events.Error, (error) => {
    logger.error("client でエラーが起きた。", { err: error });
  });
  client.on(Events.Warn, (message) => {
    logger.warn("discord.js が警告を出した。", { detail: message });
  });
  client.on(Events.ShardError, (error, shardId) => {
    logger.error("shard でエラーが起きた。", { shardId, err: error });
  });
  client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
    logger.error("shard が切断された。", {
      shardId,
      closeCode: closeEvent.code,
    });
  });

  return client;
}
