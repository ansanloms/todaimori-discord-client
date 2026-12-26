import { expect, test } from "bun:test";
import { ChannelType } from "discord.js";
import { GUILD_VOICE } from "../settings/resolve.ts";

test("GUILD_VOICE は discord.js の ChannelType.GuildVoice と一致する", () => {
  expect(GUILD_VOICE).toBe(ChannelType.GuildVoice);
});
