# 開発

## import 規則

`bunfig.toml` の `no-restricted-imports` が層をまたぐ import を `bun run lint` で止める。違反のメッセージにある番号は次の規則を指す。層は `src/` 直下のディレクトリである。

- 規則 1: `discord.js` を import してよいのは `src/discord/` だけ。`discord.js/` 配下のパスも同じ。
- 規則 2: `@ansanloms/todaimori-server` を import してよいのは `src/server/` だけ。`@ansanloms/todaimori-server/` 配下のパスも同じ。ほかの層は型を `src/server/events.ts` 経由で使う。
- 規則 3: `src/server/` は `src/discord/` と `src/bridge/` を import しない。
- 規則 4: `src/discord/` が `src/server/` と `src/bridge/` を import してよいのは `import type` だけ。
- 規則 5: `src/bridge/` が `src/discord/` を import してよいのは `import type` だけ。
- 規則 6: `src/` 直下のファイル (`main.ts`、`*Wiring.ts` 等) は全ディレクトリを配線する。規則 1・2 は `src/` 直下にも掛かる。
- 規則 7: `src/settings/` は `src/discord/`・`src/server/`・`src/bridge/` を import しない。

動的な `import()` は `no-restricted-imports` が検査できないため、`src/` 全体で禁止している。

`src/discord/` と `src/bridge/` では `@typescript-eslint/no-import-type-side-effects` も有効にしている。

## E2E 試験

server と client をローカルで起動し、Discord を経由して動作を確かめる。slash command・ボタン・select・modal は bot からは操作できない。そこで、発言は試験用の bot に投稿させ、承認と質問は server の API で解決する。

- 試験用の bot を client の bot とは別に用意する。client は `.env` を書き換えず、`DISCORD_USER_ID=<試験用の bot の ID>` を環境変数で上書きして起動する。試験用の bot の名義で Discord の REST API から mention を投稿する。
- 設定ディレクトリは `TODAIMORI_CONFIG_DIR` を環境変数で上書きして、試験用のものを使う。config ディレクトリの変更は監視して自動で読み直す。結果は `<configDir>/.reload-status.json` に書く。`trigger: all` を新しく使い始めたときだけ、反映に再起動が要る。
- 承認と質問は server の `POST /approvals/{id}/answer` と `POST /questions/{id}/answer` を直接呼んで解決する。
- 期限切れを試すときは、server を `TODAIMORI_ANSWER_TIMEOUT_SECONDS=45` のように短い期限で起動する。

投稿、ログの整形、server の API の呼び出しをまとめた補助スクリプトは、[#65](https://github.com/ansanloms/todaimori-discord-client/issues/65) の「追記 6」にある。ミューテーション相当の確認に使ったスクリプトは [#67](https://github.com/ansanloms/todaimori-discord-client/issues/67) にある。
