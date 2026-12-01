import { LOG_LEVELS, type LogLevel } from "./logger.ts";

export type Config = {
  discordToken: string;
  serverUrl: string;
  logLevel: LogLevel;
};

const DEFAULT_SERVER_URL = "http://127.0.0.1:3000";
const DEFAULT_LOG_LEVEL: LogLevel = "info";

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

  // 値そのものはメッセージに含めない。
  const logLevel = env.LOG_LEVEL || DEFAULT_LOG_LEVEL;
  if (!isLogLevel(logLevel)) {
    throw new Error(
      `環境変数 LOG_LEVEL は ${LOG_LEVELS.join("・")} のいずれかである必要がある。`,
    );
  }

  return { discordToken, serverUrl, logLevel };
}
