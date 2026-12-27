import type { Logger } from "../logging/logging.ts";
import type { Voice } from "./voice.ts";

export type VoiceFollowDeps = {
  logger: Logger;
  // その VC に自動で入るか。
  autoJoin: (channelId: string) => boolean;
  // 並びの早いユーザほど優先する。
  userIds: readonly string[];
  // ユーザがいる VC の ID。いなければ null。
  userChannel: (userId: string) => string | null;
  // bot がいる VC の ID。いなければ null。
  botChannel: () => string | null;
  join: Voice["join"];
  leave: Voice["leave"];
};

export type VoiceFollow = {
  // 許可ユーザの VC の状況に bot の居場所を揃える。入る先は、許可ユーザのいる VC のうち autoJoin が true のものの先頭。bot が許可ユーザと同じ VC にいる間は何もしない。何度呼んでも、状況が同じなら結果は同じ。
  sync: () => Promise<void>;
};

export function createVoiceFollow(deps: VoiceFollowDeps): VoiceFollow {
  const { logger } = deps;

  const sync = async (): Promise<void> => {
    const present = deps.userIds.flatMap((userId) => {
      const channelId = deps.userChannel(userId);
      return channelId === null ? [] : [{ userId, channelId }];
    });
    const botChannelId = deps.botChannel();

    if (present.some((user) => user.channelId === botChannelId)) {
      return;
    }
    const joinable = present.filter((user) => deps.autoJoin(user.channelId));
    if (joinable.length === 0) {
      if (botChannelId !== null) {
        await deps.leave();
        logger.info("自動で入る VC に許可ユーザがいないので、VC から出た。", {
          "todaimori.discord.channel.id": botChannelId,
        });
      }
      return;
    }
    const target = joinable[0];
    const result = await deps.join(target.userId);
    if (result === "joined") {
      logger.info("許可ユーザを追って VC に入った。", {
        "todaimori.discord.channel.id": target.channelId,
        "todaimori.discord.user.id": target.userId,
      });
    } else if (result === "failed") {
      logger.warn("許可ユーザを追って VC に入れなかった。", {
        "todaimori.discord.channel.id": target.channelId,
        "todaimori.discord.user.id": target.userId,
      });
    }
  };

  return { sync };
}
