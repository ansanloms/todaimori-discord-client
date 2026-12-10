import path from "node:path";
import { LOG_LEVELS, type LogLevel } from "./logger.ts";
import { DISCORD_ID_PATTERN } from "./settings/discordId.ts";

export type Config = {
  discordToken: string;
  serverUrl: string;
  sttUrl: string | null; // TODAIMORI_STT_URL。未設定なら null
  ttsUrl: string | null; // TODAIMORI_TTS_URL。未設定なら null
  configDir: string; // TODAIMORI_CONFIG_DIR
  idPrefix: string; // TODAIMORI_ID_PREFIX
  guildId: string; // DISCORD_GUILD_ID
  userIds: readonly string[]; // DISCORD_USER_ID
  logLevel: LogLevel; // LOG_LEVEL
};

const DEFAULT_SERVER_URL = "http://127.0.0.1:3000";
const DEFAULT_ID_PREFIX = "discord";
const DEFAULT_LOG_LEVEL: LogLevel = "INFO";

// 接頭辞に ":" と "." を許さない。照合を "<prefix>:" で行えば、前方一致する接頭辞同士でも取り違えない。
const ID_PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// 会話 ID は "<prefix>:<ID>" で、server の上限は 128 文字である。
// Discord の ID は 64 bit の整数で、10 進で最大 20 桁になる。128 - 1 (":") - 20 = 107。
const MAX_ID_PREFIX_LENGTH = 107;

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

// 環境変数を検査して設定にする。空文字も未設定と同じに扱い、不正なら起動を止める。
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const discordToken = env.DISCORD_TOKEN;
  if (!discordToken) {
    throw new Error("環境変数 DISCORD_TOKEN は必須である。");
  }

  // 接続先は http(s) の URL に限る。後段で壊れた URL を扱わないよう、ここで弾く。
  const serverUrl = env.TODAIMORI_SERVER_URL || DEFAULT_SERVER_URL;
  if (
    !URL.canParse(serverUrl) ||
    !["http:", "https:"].includes(new URL(serverUrl).protocol)
  ) {
    throw new Error(
      "環境変数 TODAIMORI_SERVER_URL は http または https の URL である必要がある。",
    );
  }

  const sttUrl = env.TODAIMORI_STT_URL || null;
  if (
    sttUrl !== null &&
    (!URL.canParse(sttUrl) ||
      !["http:", "https:"].includes(new URL(sttUrl).protocol))
  ) {
    throw new Error(
      "環境変数 TODAIMORI_STT_URL は http または https の URL である必要がある。",
    );
  }

  const ttsUrl = env.TODAIMORI_TTS_URL || null;
  if (
    ttsUrl !== null &&
    (!URL.canParse(ttsUrl) ||
      !["http:", "https:"].includes(new URL(ttsUrl).protocol))
  ) {
    throw new Error(
      "環境変数 TODAIMORI_TTS_URL は http または https の URL である必要がある。",
    );
  }

  // 存在の確認はここでは行わない。設定ディレクトリの読み込みが行う。
  const rawConfigDir = env.TODAIMORI_CONFIG_DIR;
  if (!rawConfigDir) {
    throw new Error("環境変数 TODAIMORI_CONFIG_DIR は必須である。");
  }
  const configDir = path.resolve(rawConfigDir);

  const idPrefix = env.TODAIMORI_ID_PREFIX || DEFAULT_ID_PREFIX;
  if (!ID_PREFIX_PATTERN.test(idPrefix)) {
    throw new Error(
      "環境変数 TODAIMORI_ID_PREFIX は英数字で始まり、英数字・_・- だけからなる必要がある。",
    );
  }

  if (idPrefix.length > MAX_ID_PREFIX_LENGTH) {
    throw new Error(
      `環境変数 TODAIMORI_ID_PREFIX は ${MAX_ID_PREFIX_LENGTH} 文字以内である必要がある。`,
    );
  }

  const guildId = env.DISCORD_GUILD_ID;
  if (!guildId) {
    throw new Error("環境変数 DISCORD_GUILD_ID は必須である。");
  }
  if (!DISCORD_ID_PATTERN.test(guildId)) {
    throw new Error(
      "環境変数 DISCORD_GUILD_ID は数字だけの文字列である必要がある。",
    );
  }

  const rawUserIds = env.DISCORD_USER_ID;
  if (!rawUserIds) {
    throw new Error("環境変数 DISCORD_USER_ID は必須である。");
  }
  const parsedUserIds = rawUserIds.split(",").map((id) => id.trim());
  if (parsedUserIds.some((id) => !DISCORD_ID_PATTERN.test(id))) {
    throw new Error(
      "環境変数 DISCORD_USER_ID はカンマ区切りの、数字だけの文字列である必要がある。",
    );
  }
  // 重複は最初に現れた順を残して除く。
  const userIds = [...new Set(parsedUserIds)];

  // 値そのものはメッセージに含めない。
  // 大文字と小文字を区別せずに受け付け、内部では大文字に直す。
  // ASCII の英字だけに限る。toUpperCase は ı (トルコ語の点の無い i) を I に直し、ınfo が INFO になってしまう。
  const rawLogLevel = env.LOG_LEVEL || DEFAULT_LOG_LEVEL;
  const logLevel = /^[A-Za-z]+$/.test(rawLogLevel)
    ? rawLogLevel.toUpperCase()
    : rawLogLevel;
  if (!isLogLevel(logLevel)) {
    throw new Error(
      `環境変数 LOG_LEVEL は ${LOG_LEVELS.join("・")} のいずれかである必要がある。`,
    );
  }

  return {
    discordToken,
    serverUrl,
    sttUrl,
    ttsUrl,
    configDir,
    idPrefix,
    guildId,
    userIds,
    logLevel,
  };
}
