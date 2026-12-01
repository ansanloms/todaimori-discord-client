import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "./config.ts";

test("DISCORD_TOKEN があれば discordToken に入る", () => {
  const config = loadConfig({ DISCORD_TOKEN: "token" });

  assert.equal(config.discordToken, "token");
});

test("DISCORD_TOKEN が未設定なら変数名を含むエラーを投げる", () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN/);
});

test("DISCORD_TOKEN が空文字なら変数名を含むエラーを投げる", () => {
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "" }), /DISCORD_TOKEN/);
});
