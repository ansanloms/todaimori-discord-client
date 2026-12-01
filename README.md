# todaimori-discord-client

todaimori-server に接続する Discord client である。現状は Discord gateway への接続までを実装している。

## 必要なもの

- Node 26 (`.node-version` を参照)
- Discord の bot token
- [todaimori-server](https://github.com/ansanloms/todaimori-server) (REST API の接続先)

## 起動手順

1. `npm ci` で依存を入れる。
2. `.env.example` を `.env` に写し、`DISCORD_TOKEN` に bot token を書く。
3. `npm start` で起動する。ログインに成功すると、bot の tag をログに出す。

`DISCORD_TOKEN` が未設定または空文字の場合は、エラーを出して起動しない。

`TODAIMORI_SERVER_URL` で todaimori-server の URL を指定する。任意で、未設定または空文字なら `http://127.0.0.1:3000` を使う。http または https 以外の値や URL として不正な値は、エラーを出して起動しない。

## サーバの型の更新

サーバの型は git 依存の `@ansanloms/todaimori-server` から取る。更新は手動で行う。`npm install -D "github:ansanloms/todaimori-server#main"` で取り直し、`hono` をサーバが pin している版に合わせる (Hono の RPC は client とサーバで hono の版を揃える必要があるため)。

## 開発用のコマンド

- `npm run check`: 型を検査する。
- `npm run lint`: oxlint、oxfmt を実行する。
- `npm run fix`: lint の指摘を自動で直す。
- `npm test`: テストを実行する。
- `npm run dev`: ファイルの変更を監視して再起動する。
