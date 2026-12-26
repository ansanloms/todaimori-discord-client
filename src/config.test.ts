import path from "node:path";
import { expect, test } from "bun:test";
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

  expect(config.discordToken).toBe("token");
});

test("DISCORD_TOKEN が未設定なら変数名を含むエラーを投げる", () => {
  expect(() => loadConfig({ ...BASE_ENV, DISCORD_TOKEN: undefined })).toThrow(
    /DISCORD_TOKEN/,
  );
});

test("DISCORD_TOKEN が空文字なら変数名を含むエラーを投げる", () => {
  expect(() => loadConfig({ ...BASE_ENV, DISCORD_TOKEN: "" })).toThrow(
    /DISCORD_TOKEN/,
  );
});

test("TODAIMORI_SERVER_URL が未設定なら既定値になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  expect(config.serverUrl).toBe("http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL が空文字なら既定値になる", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "" });

  expect(config.serverUrl).toBe("http://127.0.0.1:3000");
});

test("TODAIMORI_SERVER_URL を指定すると serverUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_SERVER_URL: "https://example.com:8080",
  });

  expect(config.serverUrl).toBe("https://example.com:8080");
});

test("TODAIMORI_SERVER_URL が URL として不正なら変数名を含むエラーを投げる", () => {
  expect(() =>
    loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "not a url" }),
  ).toThrow(/TODAIMORI_SERVER_URL/);
});

test("TODAIMORI_SERVER_URL が http(s) 以外なら変数名を含むエラーを投げる", () => {
  expect(() =>
    loadConfig({ ...BASE_ENV, TODAIMORI_SERVER_URL: "ftp://example.com" }),
  ).toThrow(/TODAIMORI_SERVER_URL/);
});

test("TODAIMORI_CONFIG_DIR が未設定なら変数名を含むエラーを投げる", () => {
  expect(() =>
    loadConfig({ ...BASE_ENV, TODAIMORI_CONFIG_DIR: undefined }),
  ).toThrow(/TODAIMORI_CONFIG_DIR/);
});

test("TODAIMORI_CONFIG_DIR が空文字なら変数名を含むエラーを投げる", () => {
  expect(() => loadConfig({ ...BASE_ENV, TODAIMORI_CONFIG_DIR: "" })).toThrow(
    /TODAIMORI_CONFIG_DIR/,
  );
});

test("TODAIMORI_CONFIG_DIR は絶対パスにして configDir に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_CONFIG_DIR: "relative/dir",
  });

  expect(config.configDir).toBe(path.resolve("relative/dir"));
});

test("TODAIMORI_ID_PREFIX が未設定なら discord になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  expect(config.idPrefix).toBe("discord");
});

test("TODAIMORI_ID_PREFIX が空文字なら discord になる", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "" });

  expect(config.idPrefix).toBe("discord");
});

test("TODAIMORI_ID_PREFIX を指定すると idPrefix に入る", () => {
  const config = loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "my_bot-2" });

  expect(config.idPrefix).toBe("my_bot-2");
});

test("TODAIMORI_ID_PREFIX に使えない文字があれば変数名を含むエラーを投げる", () => {
  for (const value of ["a:b", "a.b", "-a", "_a", "日本語", "a b"]) {
    expect(
      () => loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: value }),
      value,
    ).toThrow(/TODAIMORI_ID_PREFIX/);
  }
});

test("TODAIMORI_ID_PREFIX は 107 文字なら通り、108 文字ならエラーを投げる", () => {
  const ok = "a".repeat(107);
  expect(loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: ok }).idPrefix).toBe(
    ok,
  );
  expect(() =>
    loadConfig({ ...BASE_ENV, TODAIMORI_ID_PREFIX: "a".repeat(108) }),
  ).toThrow(/TODAIMORI_ID_PREFIX/);
});

test("DISCORD_GUILD_ID が未設定・空文字なら変数名を含むエラーを投げる", () => {
  for (const value of [undefined, ""]) {
    expect(() => loadConfig({ ...BASE_ENV, DISCORD_GUILD_ID: value })).toThrow(
      /DISCORD_GUILD_ID/,
    );
  }
});

test("DISCORD_GUILD_ID が数字だけでなければ変数名を含むエラーを投げる", () => {
  expect(() => loadConfig({ ...BASE_ENV, DISCORD_GUILD_ID: "12ab" })).toThrow(
    /DISCORD_GUILD_ID/,
  );
});

test("DISCORD_GUILD_ID は文字列のまま guildId に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    DISCORD_GUILD_ID: "0123456789012345678901",
  });

  expect(config.guildId).toBe("0123456789012345678901");
});

test("DISCORD_USER_ID が未設定・空文字なら変数名を含むエラーを投げる", () => {
  for (const value of [undefined, ""]) {
    expect(() => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: value })).toThrow(
      /DISCORD_USER_ID/,
    );
  }
});

test("DISCORD_USER_ID が数字だけでなければ変数名を含むエラーを投げる", () => {
  expect(() => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "user" })).toThrow(
    /DISCORD_USER_ID/,
  );
});

test("DISCORD_USER_ID は文字列のまま userIds に入る", () => {
  const config = loadConfig({ ...BASE_ENV });

  expect(config.userIds).toStrictEqual(["987654321098765432"]);
});

test("DISCORD_USER_ID はカンマ区切りで複数指定できる", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111,222" });

  expect(config.userIds).toStrictEqual(["111", "222"]);
});

test("DISCORD_USER_ID の各要素の前後の空白は除く", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111, 222" });

  expect(config.userIds).toStrictEqual(["111", "222"]);
});

test("DISCORD_USER_ID の重複は 1 つにまとめる", () => {
  const config = loadConfig({ ...BASE_ENV, DISCORD_USER_ID: "111,111" });

  expect(config.userIds).toStrictEqual(["111"]);
});

test("DISCORD_USER_ID に空の要素や数字だけでない要素があれば変数名を含むエラーを投げる", () => {
  for (const value of ["111,,222", "111,", "111,user"]) {
    expect(() => loadConfig({ ...BASE_ENV, DISCORD_USER_ID: value })).toThrow(
      /DISCORD_USER_ID/,
    );
  }
});

test("LOG_LEVEL が未設定なら INFO になる", () => {
  const config = loadConfig({ ...BASE_ENV });

  expect(config.logLevel).toBe("INFO");
});

test("LOG_LEVEL が空文字なら INFO になる", () => {
  const config = loadConfig({ ...BASE_ENV, LOG_LEVEL: "" });

  expect(config.logLevel).toBe("INFO");
});

test("LOG_LEVEL に 4 つの水準を指定すると logLevel に入る", () => {
  for (const level of ["ERROR", "WARN", "INFO", "DEBUG"] as const) {
    const config = loadConfig({ ...BASE_ENV, LOG_LEVEL: level });

    expect(config.logLevel).toBe(level);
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

    expect(config.logLevel).toBe(expected);
  }
});

test("LOG_LEVEL に ASCII でない文字を含む値は、大文字に直すと水準になっても不正として扱う", () => {
  for (const value of ["ınfo", "ınfo ", "dEbuğ", "ＩＮＦＯ"]) {
    let error: unknown;
    try {
      loadConfig({ ...BASE_ENV, LOG_LEVEL: value });
    } catch (e) {
      error = e;
    }
    expect(error, value).toBeInstanceOf(Error);
    expect((error as Error).message, value).toMatch(/LOG_LEVEL/);
    expect((error as Error).message, value).not.toContain(value);
  }
});

test("LOG_LEVEL が不正なら変数名を含み、値を含まないエラーを投げる", () => {
  let error: unknown;
  try {
    loadConfig({ ...BASE_ENV, LOG_LEVEL: "bogus" });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/LOG_LEVEL/);
  expect((error as Error).message).not.toContain("bogus");
});

test("TODAIMORI_STT_URL が未設定か空文字なら null になる", () => {
  expect(loadConfig({ ...BASE_ENV }).sttUrl).toBe(null);
  expect(loadConfig({ ...BASE_ENV, TODAIMORI_STT_URL: "" }).sttUrl).toBe(null);
});

test("TODAIMORI_STT_URL があれば sttUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_STT_URL: "https://stt.example.com",
  });

  expect(config.sttUrl).toBe("https://stt.example.com");
});

test("TODAIMORI_STT_URL が URL でないか http(s) でないなら変数名を含むエラーを投げる", () => {
  for (const value of ["not a url", "ftp://stt.example.com"]) {
    expect(() => loadConfig({ ...BASE_ENV, TODAIMORI_STT_URL: value })).toThrow(
      /TODAIMORI_STT_URL/,
    );
  }
});

test("TODAIMORI_TTS_URL が未設定か空文字なら null になる", () => {
  expect(loadConfig({ ...BASE_ENV }).ttsUrl).toBe(null);
  expect(loadConfig({ ...BASE_ENV, TODAIMORI_TTS_URL: "" }).ttsUrl).toBe(null);
});

test("TODAIMORI_TTS_URL があれば ttsUrl に入る", () => {
  const config = loadConfig({
    ...BASE_ENV,
    TODAIMORI_TTS_URL: "https://tts.example.com",
  });

  expect(config.ttsUrl).toBe("https://tts.example.com");
});

test("TODAIMORI_TTS_URL が URL でないか http(s) でないなら変数名を含むエラーを投げる", () => {
  for (const value of ["not a url", "ftp://tts.example.com"]) {
    expect(() => loadConfig({ ...BASE_ENV, TODAIMORI_TTS_URL: value })).toThrow(
      /TODAIMORI_TTS_URL/,
    );
  }
});
