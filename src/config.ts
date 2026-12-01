export type Config = {
  discordToken: string;
};

// 環境変数を検査して設定にする。空文字も未設定と同じに扱い、不正なら起動を止める。
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const discordToken = env.DISCORD_TOKEN;
  if (!discordToken) {
    throw new Error("環境変数 DISCORD_TOKEN は必須である。");
  }

  return { discordToken };
}
