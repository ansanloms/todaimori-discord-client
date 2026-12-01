# todaimori-discord-client

## 環境変数

| 変数                   | 必須 | 既定値                  | 内容                                                                                           |
| ---------------------- | ---- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`        | 必須 | なし                    | Discord の bot token。未設定なら起動しない。                                                   |
| `TODAIMORI_SERVER_URL` | 任意 | `http://127.0.0.1:3000` | todaimori-server の URL。http または https の URL に限る。                                     |
| `TODAIMORI_CONFIG_DIR` | 必須 | なし                    | 設定ディレクトリ (`conversations/` と `schedulers/` を置く場所) のパス。未設定なら起動しない。 |
| `TODAIMORI_ID_PREFIX`  | 任意 | `discord`               | server の会話 ID に付ける接頭辞。英数字で始まり、英数字・`_`・`-` だけを使える。               |
| `DISCORD_GUILD_ID`     | 必須 | なし                    | 対象の Discord サーバ (guild) の ID。数字だけの文字列。未設定なら起動しない。                  |
| `DISCORD_USER_ID`      | 必須 | なし                    | bot を操作する Discord ユーザの ID。数字だけの文字列。未設定なら起動しない。                   |
| `LOG_LEVEL`            | 任意 | `info`                  | ログの水準の下限。`error`・`warn`・`info`・`debug` のいずれか。                                |

空文字は未設定と同じに扱う。不正な値なら起動を止める。

## Gateway の intent

`GUILD_MESSAGES` を使う。

設定のどれか (`general.md`・チャンネルやスレッドの個別ファイル) が `trigger: all` のときだけ、`MESSAGE_CONTENT` も指定する。`trigger: mention` だけなら指定しない。

`MESSAGE_CONTENT` は privileged intent である。指定する場合は、Developer Portal の Bot のページで Message Content Intent を有効にする。有効にしないと、Discord が close code 4014 で接続を閉じ、bot は起動できない。

## ログ

標準出力に JSON の 1 行で出す。1 行が 1 件の記録である。

### 共通の項目

- `time`: 時刻 (ISO 8601)。
- `level`: 水準。
- `msg`: 固定の文。値は含めず、別の項目に出す。

そのほかの項目は記録ごとに異なる。例外は `err` に `name`・`message`・`stack` の object として出る。`code` と `status` は、値が文字列か数値のときだけ載る。`cause` が `Error` のときは、同じ項目で `cause` に入る (深さ 3 まで)。

### 水準

`LOG_LEVEL` で指定した水準以上を出す。順序は `error` > `warn` > `info` > `debug` である。

| 水準    | 用途                                                                                          |
| ------- | --------------------------------------------------------------------------------------------- |
| `error` | 処理が失敗した。bot の接続の失敗、handler の例外、終了処理の失敗など。                        |
| `warn`  | 続行できるが、注意が要る。イベントの破棄、再接続、discord.js の警告。                         |
| `info`  | 起動・接続など、運用で追う節目。                                                              |
| `debug` | イベント 1 件ごとの記録。発言の本文のように私的な内容や秘密を含みうる値は、ここにだけ載せる。 |

### 載せないもの

- bot token と、環境変数の値そのもの。どの水準でも載せない。
- イベントの購読先を出す `url` の項目には、userinfo と query を含めない。path までを出す。
- 発言の本文、AI の応答の本文、追加の指示 (`systemPrompt`)、定期実行の `input`、承認の `input`、質問の答え。`debug` でだけ載せ、ほかの水準では長さ (文字数) だけを載せる。
- 例外が持つ要求の body と header。例外からは `name`・`message`・`stack`・`code`・`status` だけを取り出し、`cause` にも同じ項目だけを当てる。
