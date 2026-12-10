import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "./config.ts";

// 必須の変数だけを持つ最小の環境変数。
const BASE_ENV = {
  DISCORD_TOKEN: "token",
  TODAIMORI_CONFIG_DIR: "/tmp/todaimori-config",
  DISCORD_GUILD_ID: "123456789012345678",
  DISCORD_USER_ID: "987654321098765432",
};

test("DISCORD_TOKEN があれば discordToken に入る", () => {
  const config = loadConfig({ ...BASE_ENV });

  assert.equal(config.discordToken, "token");
});

test("DISCORD_TOKEN が未設定なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, DISCORD_TOKEN: undefined }),
    /DISCORD_TOKEN/,
  );
});

test("DISCORD_TOKEN が空文字なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, DISCORD_TOKEN: "" }),
    /DISCORD_TOKEN/,
  );
});

test("TODAIMORI_SERVER_URL が未設定なら既定値になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  assert.equal(config.serverUrl, "http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL が空文字なら既定値になる", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "" });

  assert.equal(config.serverUrl, "http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL を指定すると serverUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_SERVER_URL: "https://example.com:8080",
  });

  assert.equal(config.serverUrl, "https://example.com:8080");
});

test("TODAIMORI_SERVER_URL が URL として不正なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "not a url" }),
    /TODAIMORI_SERVER_URL/,
  );
});

test("TODAIMORI_SERVER_URL が http(s) 以外なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () =>
      loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "ftp://example.com" }),
    /TODAIMORI_SERVER_URL/,
  );
});

test("TODAIMORI_CONFIG_DIR が未設定なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, TODAIMORI_CONFIG_DIR: undefined }),
    /TODAIMORI_CONFIG_DIR/,
  );
});

test("TODAIMORI_CONFIG_DIR が空文字なら変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, TODAIMORI_CONFIG_DIR: "" }),
    /TODAIMORI_CONFIG_DIR/,
  );
});

test("TODAIMORI_CONFIG_DIR は絶対パスにして configDir に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_CONFIG_DIR: "relative/dir",
  });

  assert.equal(config.configDir, path.resolve("relative/dir"));
});

test("TODAIMORI_ID_PREFIX が未設定なら discord になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  assert.equal(config.idPrefix, "discord");
});

test("TODAIMORI_ID_PREFIX が空文字なら discord になる", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "" });

  assert.equal(config.idPrefix, "discord");
});

test("TODAIMORI_ID_PREFIX を指定すると idPrefix に入る", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "my_bot-2" });

  assert.equal(config.idPrefix, "my_bot-2");
});

test("TODAIMORI_ID_PREFIX に使えない文字があれば変数名を含むエラーを投げる", () => {
  for (const value of ["a:b", "a.b", "-a", "_a", "日本語", "a b"]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: value }),
      /TODAIMORI_ID_PREFIX/,
      value,
    );
  }
});

test("TODAIMORI_ID_PREFIX は 107 文字なら通り、108 文字ならエラーを投げる", () => {
  const ok = "a".repeat(107);
  assert.equal(
    loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: ok }).idPrefix,
    ok,
  );
  assert.throws(
    () => loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "a".repeat(108) }),
    /TODAIMORI_ID_PREFIX/,
  );
});

test("DISCORD_GUILD_ID が未設定・空文字なら変数名を含むエラーを投げる", () => {
  for (const value of [undefined, ""]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, DISCORD_GUILD_ID: value }),
      /DISCORD_GUILD_ID/,
    );
  }
});

test("DISCORD_GUILD_ID が数字だけでなければ変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, DISCORD_GUILD_ID: "12ab" }),
    /DISCORD_GUILD_ID/,
  );
});

test("DISCORD_GUILD_ID は文字列のまま guildId に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    DISCORD_GUILD_ID: "0123456789012345678901",
  });

  assert.equal(config.guildId, "0123456789012345678901");
});

test("DISCORD_USER_ID が未設定・空文字なら変数名を含むエラーを投げる", () => {
  for (const value of [undefined, ""]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: value }),
      /DISCORD_USER_ID/,
    );
  }
});

test("DISCORD_USER_ID が数字だけでなければ変数名を含むエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "user" }),
    /DISCORD_USER_ID/,
  );
});

test("DISCORD_USER_ID は文字列のまま userIds に入る", () => {
  const config = loadConfig({ ...BASE_ENV });

  assert.deepEqual(config.userIds, ["987654321098765432"]);
});

test("DISCORD_USER_ID はカンマ区切りで複数指定できる", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111,222" });

  assert.deepEqual(config.userIds, ["111", "222"]);
});

test("DISCORD_USER_ID の各要素の前後の空白は除く", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111, 222" });

  assert.deepEqual(config.userIds, ["111", "222"]);
});

test("DISCORD_USER_ID の重複は 1 つにまとめる", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111,111" });

  assert.deepEqual(config.userIds, ["111"]);
});

test("DISCORD_USER_ID に空の要素や数字だけでない要素があれば変数名を含むエラーを投げる", () => {
  for (const value of ["111,,222", "111,", "111,user"]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: value }),
      /DISCORD_USER_ID/,
    );
  }
});

test("LOG_LEVEL が未設定なら INFO になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  assert.equal(config.logLevel, "INFO");
});

test("LOG_LEVEL が空文字なら INFO になる", () => {
  const config = loadConfig({ ...BASE_ENV, LOG_LEVEL: "" });

  assert.equal(config.logLevel, "INFO");
});

test("LOG_LEVEL に 4 つの水準を指定すると logLevel に入る", () => {
  for (const level of ["ERROR", "WARN", "INFO", "DEBUG"] as const) {
    const config = loadConfig({ ...BASE_ENV, LOG_LEVEL: level });

    assert.equal(config.logLevel, level);
  }
});

test("LOG_LEVEL は大文字と小文字を区別せず、大文字に直して logLevel に入る", () => {
  for (const [input, expected] of [
    ["error", "ERROR"],
    ["Warn", "WARN"],
    ["info", "INFO"],
    ["dEbUg", "DEBUG"],
  ] as const) {
    const config = loadConfig({ ...BASE_ENV, LOG_LEVEL: input });

    assert.equal(config.logLevel, expected);
  }
});

test("LOG_LEVEL に ASCII でない文字を含む値は、大文字に直すと水準になっても不正として扱う", () => {
  for (const value of ["ınfo", "ınfo ", "dEbuğ", "ＩＮＦＯ"]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, LOG_LEVEL: value }),
      (error: unknown) =>
        error instanceof Error &&
        /LOG_LEVEL/.test(error.message) &&
        !error.message.includes(value),
      value,
    );
  }
});

test("LOG_LEVEL が不正なら変数名を含み、値を含まないエラーを投げる", () => {
  assert.throws(
    () => loadConfig({ ...BASE_ENV, LOG_LEVEL: "bogus" }),
    (error: unknown) =>
      error instanceof Error &&
      /LOG_LEVEL/.test(error.message) &&
      !error.message.includes("bogus"),
  );
});

test("TODAIMORI_STT_URL が未設定か空文字なら null になる", () => {
  assert.equal(loadConfig({ ...BASE_ENV }).sttUrl, null);
  assert.equal(loadConfig({ ...BASE_ENV, TODAIMORI_STT_URL: "" }).sttUrl, null);
});

test("TODAIMORI_STT_URL があれば sttUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_STT_URL: "https://stt.example.com",
  });

  assert.equal(config.sttUrl, "https://stt.example.com");
});

test("TODAIMORI_STT_URL が URL でないか http(s) でないなら変数名を含むエラーを投げる", () => {
  for (const value of ["not a url", "ftp://stt.example.com"]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, TODAIMORI_STT_URL: value }),
      /TODAIMORI_STT_URL/,
    );
  }
});

test("TODAIMORI_TTS_URL が未設定か空文字なら null になる", () => {
  assert.equal(loadConfig({ ...BASE_ENV }).ttsUrl, null);
  assert.equal(loadConfig({ ...BASE_ENV, TODAIMORI_TTS_URL: "" }).ttsUrl, null);
});

test("TODAIMORI_TTS_URL があれば ttsUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_TTS_URL: "https://tts.example.com",
  });

  assert.equal(config.ttsUrl, "https://tts.example.com");
});

test("TODAIMORI_TTS_URL が URL でないか http(s) でないなら変数名を含むエラーを投げる", () => {
  for (const value of ["not a url", "ftp://tts.example.com"]) {
    assert.throws(
      () => loadConfig({ ...BASE_ENV, TODAIMORI_TTS_URL: value }),
      /TODAIMORI_TTS_URL/,
    );
  }
});
