import { Client, Events, GatewayIntentBits } from "discord.js";

// Client を作ってイベントを購読する。login は呼び出し側が行う。
export function createBot(): Client {
  // 接続するだけなら Guilds で足りる。privileged intent は使わない。
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, (readyClient) => {
    console.log(`ログインした: ${readyClient.user.tag}`);
  });
  client.on(Events.Error, (error) => {
    console.error("client でエラーが起きた。", error);
  });
  client.on(Events.Warn, (message) => {
    console.warn(message);
  });
  client.on(Events.ShardError, (error, shardId) => {
    console.error(`shard ${shardId} でエラーが起きた。`, error);
  });
  client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
    console.error(
      `shard ${shardId} が切断された。close code は ${closeEvent.code}。`,
    );
  });

  return client;
}
