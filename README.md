# todaimori-discord-client

todaimori-server に接続する Discord client である。現状は Discord gateway への接続までを実装している。

## 必要なもの

- Node 26 (`.node-version` を参照)
- Discord の bot token

## 起動手順

1. `npm ci` で依存を入れる。
2. `.env.example` を `.env` に写し、`DISCORD_TOKEN` に bot token を書く。
3. `npm start` で起動する。ログインに成功すると、bot の tag をログに出す。

`DISCORD_TOKEN` が未設定または空文字の場合は、エラーを出して起動しない。

## 開発用のコマンド

- `npm run check`: 型を検査する。
- `npm run lint`: oxlint、oxfmt、textlint を実行する。
- `npm run fix`: lint の指摘を自動で直す。
- `npm test`: テストを実行する。
- `npm run dev`: ファイルの変更を監視して再起動する。
