# 開発

## E2E 試験

server と client をローカルで起動し、Discord を経由して動作を確かめる。slash command・ボタン・select・modal は bot からは操作できない。そこで、発言は試験用の bot に投稿させ、承認と質問は server の API で解決する。

- 試験用の bot を client の bot とは別に用意する。client は `.env` を書き換えず、`DISCORD_USER_ID=<試験用の bot の ID>` を環境変数で上書きして起動する。試験用の bot の名義で Discord の REST API から mention を投稿する。
- 設定ディレクトリは `TODAIMORI_CONFIG_DIR` を環境変数で上書きして、試験用のものを使う。config ディレクトリの変更は監視して自動で読み直す。結果は `<configDir>/.reload-status.json` に書く。`trigger: all` を新しく使い始めたときだけ、反映に再起動が要る。
- 承認と質問は server の `POST /approvals/{id}/answer` と `POST /questions/{id}/answer` を直接呼んで解決する。
- 期限切れを試すときは、server を `TODAIMORI_ANSWER_TIMEOUT_SECONDS=45` のように短い期限で起動する。
- 実行時カバレッジは `NODE_V8_COVERAGE=<ディレクトリ>` を付けて起動して取る。`node --watch` の親を先に止めると、子がカバレッジを書き出す前に落ちる。`--watch` なしで起動するか、子だけを SIGTERM で止める。

投稿、ログの整形、server の API の呼び出しをまとめた補助スクリプトは、[#65](https://github.com/ansanloms/todaimori-discord-client/issues/65) の「追記 6」にある。ミューテーション相当の確認に使ったスクリプトは [#67](https://github.com/ansanloms/todaimori-discord-client/issues/67) にある。
