import { Client, Events, GatewayIntentBits } from "discord.js";
import type { Interaction } from "discord.js";
import type { Logger } from "../logger.ts";

export type BotOptions = {
  onInteraction: (interaction: Interaction) => Promise<void>;
};

// Client を作ってイベントを購読する。login は呼び出し側が行う。
export function createBot(logger: Logger, options: BotOptions): Client {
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
  client.on(Events.InteractionCreate, (interaction) => {
    options.onInteraction(interaction).catch((error: unknown) => {
      logger.error("interaction の処理に失敗した。", { err: error });
    });
  });

  return client;
}
