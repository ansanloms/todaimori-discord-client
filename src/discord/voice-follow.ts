import type { Logger } from "../logger.ts";
import type { Voice } from "./voice.ts";

export type VoiceFollowDeps = {
  logger: Logger;
  autoJoin: () => boolean;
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
  // 許可ユーザの VC の状況に bot の居場所を揃える。入る処理は autoJoin が true のときだけ。出る処理は autoJoin に関わらず行う。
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
    if (!deps.autoJoin() || present.length === 0) {
      if (botChannelId !== null) {
        await deps.leave();
        logger.info(
          "bot のいる VC に許可ユーザがいなくなったので、VC から出た。",
          {
            "todaimori.discord.channel.id": botChannelId,
          },
        );
      }
      return;
    }
    const target = present[0];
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
