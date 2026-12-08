import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType } from "discord.js";
import { GUILD_VOICE } from "../settings/resolve.ts";

test("GUILD_VOICE は discord.js の ChannelType.GuildVoice と一致する", () => {
  assert.equal(GUILD_VOICE, ChannelType.GuildVoice);
});
