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

## 動作

### AI の応答の投稿

server から受け取った `message.created` を、会話 ID に対応する Discord の channel または thread へ投稿する。

- 会話 ID は `<接頭辞>:<channel ID>` の形で、`<channel ID>` の channel (thread を含む) へ投稿する。接頭辞は `TODAIMORI_ID_PREFIX` である。
- 接頭辞が違う会話、`<接頭辞>:sched:` で始まる定期実行の会話、`<接頭辞>:` の後ろが数字だけでない会話は投稿しない。
- `DISCORD_GUILD_ID` 以外のギルドにある channel、メッセージを送れない種類の channel、ギルドの情報がまだ手元に無く引けない channel にも投稿しない。いずれも warn のログを出して捨てる。
- 削除された channel と、bot が見られない channel は、取得の時点で例外になる。送信の失敗と同じく error のログを出して捨てる。
- 応答が 2000 文字を超える場合は、空行、改行、文字数の順に切る位置を探して断片に分け、先頭から順に送る。コードブロックの途中で切れても、閉じ直しや開き直しはしない。
- 応答にメンションが含まれていても、通知は送らない。
- 同じ会話の応答は受け取った順に 1 件ずつ送る。別の会話は並行に送る。
- 送信に失敗したら、その応答の残りの断片を捨てる。次の応答は改めて送る。

### 失敗の通知

server から `failure` を受け取ったら、投稿先に固定の文 (`応答の生成に失敗した。`) を送る。`detail` は server が出す人が読む文で、原因を追うために error の水準に載せる。Discord には出さない。

### 終了

SIGINT・SIGTERM を受けたら、購読を閉じ、送信待ちの応答を最大 5 秒待ってから、Discord の接続を破棄する。5 秒で送り終えなかった分は捨てる。

### 切断中の応答

イベントの購読が切れている間に server が出した応答は、再接続しても受け取れない。投稿されないまま失われる。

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
| `error` | 処理が失敗した。bot の接続の失敗、handler の例外、投稿の失敗、終了処理の失敗など。            |
| `warn`  | 続行できるが、注意が要る。イベントの破棄、投稿先を使えない場合、再接続、discord.js の警告。   |
| `info`  | 起動・接続など、運用で追う節目。                                                              |
| `debug` | イベント 1 件ごとの記録。発言の本文のように私的な内容や秘密を含みうる値は、ここにだけ載せる。 |

### 載せないもの

- bot token と、環境変数の値そのもの。どの水準でも載せない。
- イベントの購読先を出す `url` の項目には、userinfo と query を含めない。path までを出す。
- 発言の本文、AI の応答の本文、追加の指示 (`systemPrompt`)、定期実行の `input`、承認の `input`、質問の答え。`debug` でだけ載せ、ほかの水準では長さ (文字数) だけを載せる。
- 例外が持つ要求の body と header。例外からは `name`・`message`・`stack`・`code`・`status` だけを取り出し、`cause` にも同じ項目だけを当てる。
