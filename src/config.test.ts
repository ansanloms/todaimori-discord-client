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

test("TODAIMORI_SERVER_URL が未設定なら既定値になる", () => {
  const config = loadConfig({ DISCORD_TOKEN: "token" });

  assert.equal(config.serverUrl, "http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL が空文字なら既定値になる", () => {
  const config = loadConfig({
    DISCORD_TOKEN: "token",
    TODAIMORI_SERVER_URL: "",
  });

  assert.equal(config.serverUrl, "http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL を指定すると serverUrl に入る", () => {
  const config = loadConfig({
    DISCORD_TOKEN: "token",
    TODAIMORI_SERVER_URL: "https://example.com:8080",
  });

  assert.equal(config.serverUrl, "https://example.com:8080");
});

test("TODAIMORI_SERVER_URL が URL として不正なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () =>
      loadConfig({ DISCORD_TOKEN: "token", TODAIMORI_SERVER_URL: "not a url" }),
    /TODAIMORI_SERVER_URL/,
  );
});

test("TODAIMORI_SERVER_URL が http(s) 以外なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () =>
      loadConfig({
        DISCORD_TOKEN: "token",
        TODAIMORI_SERVER_URL: "ftp://example.com",
      }),
    /TODAIMORI_SERVER_URL/,
  );
});
