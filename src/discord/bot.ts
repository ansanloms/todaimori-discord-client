import { Client, Events, GatewayIntentBits } from "discord.js";
import type { Interaction, Message, VoiceState } from "discord.js";
import type { Logger } from "../logging/logging.ts";

export type BotOptions = {
  onInteraction: (interaction: Interaction) => Promise<void>;
  onMessage: (message: Message) => Promise<void>;
  onVoiceStateUpdate: (
    oldState: VoiceState,
    newState: VoiceState,
  ) => Promise<void>;
  // true のときだけ MessageContent (privileged intent) を指定する。
  messageContent: boolean;
};

// Client を作ってイベントを購読する。login は呼び出し側が行う。
export function createBot(logger: Logger, options: BotOptions): Client {
  // 発言を受けるので GuildMessages を使う。本文が要るときだけ privileged intent の MessageContent を足す。
  // VC の操作に GuildVoiceStates を使う。privileged intent ではない。
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
  ];
  if (options.messageContent) {
    intents.push(GatewayIntentBits.MessageContent);
  }
  const client = new Client({ intents });

  client.once(Events.ClientReady, (readyClient) => {
    logger.info("ログインした。", {
      "todaimori.discord.user.tag": readyClient.user.tag,
    });
  });
  client.on(Events.Error, (error) => {
    logger.error("client でエラーが起きた。", { err: error });
  });
  client.on(Events.Warn, (message) => {
    logger.warn("discord.js が警告を出した。", {
      "todaimori.warning.message": message,
    });
  });
  client.on(Events.ShardError, (error, shardId) => {
    logger.error("shard でエラーが起きた。", {
      "todaimori.discord.shard.id": shardId,
      err: error,
    });
  });
  client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
    logger.error("shard が切断された。", {
      "todaimori.discord.shard.id": shardId,
      "todaimori.discord.gateway.close_code": closeEvent.code,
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
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    options.onVoiceStateUpdate(oldState, newState).catch((error: unknown) => {
      logger.error("VC の状態の変化の処理に失敗した。", { err: error });
    });
  });

  return client;
}

// ClientReady を 1 回だけ受ける。listener は ready になった client を受け取る。
export function onceReady(
  client: Client,
  listener: (readyClient: Client<true>) => void,
): void {
  client.once(Events.ClientReady, listener);
}

// login して、ClientReady が出るまで待つ。
// client.login() は gateway の READY で解決し、guild の cache が埋まる (ClientReady) より前に返る。
// その前に購読を始めると、応答の投稿先の channel を引けず捨ててしまうので、ClientReady まで待つ。
// 待ち受けは login の前に登録し、発火の取りこぼしを防ぐ。login が失敗したら待ち受けを外す。
// error イベントはここでは扱わない (createBot の handler がログに出す)。
export async function loginAndWaitReady(
  client: {
    login(token: string): Promise<unknown>;
    once(event: typeof Events.ClientReady, listener: () => void): unknown;
    off(event: typeof Events.ClientReady, listener: () => void): unknown;
  },
  token: string,
): Promise<void> {
  let listener: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    listener = resolve;
    client.once(Events.ClientReady, listener);
  });
  try {
    await client.login(token);
  } catch (error) {
    client.off(Events.ClientReady, listener);
    throw error;
  }
  await ready;
}
