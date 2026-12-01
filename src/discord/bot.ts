import { Client, Events, GatewayIntentBits } from "discord.js";
import type { Interaction, Message } from "discord.js";
import type { Logger } from "../logger.ts";

export type BotOptions = {
  onInteraction: (interaction: Interaction) => Promise<void>;
  onMessage: (message: Message) => Promise<void>;
  // true のときだけ MessageContent (privileged intent) を指定する。
  messageContent: boolean;
};

// Client を作ってイベントを購読する。login は呼び出し側が行う。
export function createBot(logger: Logger, options: BotOptions): Client {
  // 発言を受けるので GuildMessages を使う。本文が要るときだけ privileged intent の MessageContent を足す。
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages];
  if (options.messageContent) {
    intents.push(GatewayIntentBits.MessageContent);
  }
  const client = new Client({ intents });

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
  client.on(Events.MessageCreate, (message) => {
    options.onMessage(message).catch((error: unknown) => {
      logger.error("発言の処理に失敗した。", { err: error });
    });
  });

  return client;
}
