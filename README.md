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
| `LOG_LEVEL`            | 任意 | `INFO`                  | ログの水準の下限。`ERROR`・`WARN`・`INFO`・`DEBUG` のいずれか。大文字と小文字は区別しない。    |
| `OTEL_SERVICE_NAME`    | 任意 | なし                    | ログの `service.name` を上書きする。未設定なら `todaimori-discord-client`。                    |

空文字は未設定と同じに扱う。不正な値なら起動を止める。

## Gateway の intent

`GUILD_MESSAGES` を使う。

設定のどれか (`general.md`・チャンネルやスレッドの個別ファイル) が `trigger: all` のときだけ、`MESSAGE_CONTENT` も指定する。`trigger: mention` だけなら指定しない。

`MESSAGE_CONTENT` は privileged intent である。指定する場合は、Developer Portal の Bot のページで Message Content Intent を有効にする。有効にしないと、Discord が close code 4014 で接続を閉じ、bot は起動できない。

`MESSAGE_CONTENT` を指定しないと、Discord は本文と添付を bot を mention した発言等にしか渡さない。添付が読めるのも、その発言に限られる。

## 動作

### 発言の入力

許可された発言を、会話への入力として server へ送る。

- 画像 (JPEG・PNG・GIF・WebP) と PDF の添付を、本文と一緒に送る。それ以外の種別は送らない。画像は Discord の申告で振り分けた後、中身の形式を調べ直し、申告と違う形式で 4 種別以外のものは送らない。PDF も先頭 1,024 バイトに `%PDF-` が無ければ送らない。
- 画像は長辺 2,576 px に収める。収まっている画像は元のバイト列のまま送る。GIF を縮小するときは先頭フレームの PNG にする。
- 添付 1 件の取得は 25 MiB までにする。1 発言で送る添付の合計は base64 にした後で 30 MiB まで (元のバイト数ではおよそ 22.5 MiB) なので、1 件だけでも約 22.5 MiB を超える PDF は送れない。超える添付は送らない。
- 送れなかった添付は、本文の末尾に名前・種別・理由を注記して送る。
- 本文が空で添付だけの発言も送る。本文には定型文 (`(本文なし。添付ファイルだけの発言。)`) を補う。
- 埋め込み・poll・スタンプ・転送された発言の中身は送らない。
- 画像の縮小に `sharp` を使う。linux の x64・arm64 では glibc 2.28 以上または musl 1.2.5 以上が要る。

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

### 承認

server から `approval.requested` を受け取ったら、会話 ID に対応する channel または thread へ、ボタン付きの投稿を 1 件出す。投稿先の決め方と、投稿できない場合の扱いは「AI の応答の投稿」と同じである。`<接頭辞>:sched:` で始まる定期実行の会話の承認は出さない。期限切れに任せる。

投稿は上から、ツール名、期限、`description`、`rules`、`input` の順に並ぶ。本文は 2000 文字に収め、長い `input` は切り詰めて、省いた文字数を書く。

| ボタン           | 出す条件           | 意味                                                                                   |
| ---------------- | ------------------ | -------------------------------------------------------------------------------------- |
| 許可             | 常に               | この 1 回を許可する。                                                                  |
| 常に許可         | `rules` がある承認 | 投稿に出した規則を覚えて許可する。規則は server 全体に効き、取り消せない。             |
| 拒否             | 常に               | 拒否して、その実行を終える。同じ会話で待っているほかの承認と質問も打ち切られる。       |
| 理由を付けて拒否 | 常に               | 理由を入力する欄を開く。送った理由が AI に渡り、作業が続く。空白だけの理由は送らない。 |

- 答えの送信の結果は、押した利用者にだけ見える形で知らせる。成功したときは何も出さない。
- 投稿の書き換えは、server の `approval.resolved`・`approval.rejected` で行う。結果 (許可・拒否・期限切れ・打ち切り) を本文に書き、ボタンを外す。別の client が先に答えた場合も、この経路で片付く。
- 答えを送れなかったときはボタンを残す。自動では送り直さない。押し直す。
- 投稿の対応表はメモリだけに持つ。再起動すると空になり、再起動の前の投稿は残る。その投稿のボタンを押すと、ボタンを外して「この投稿は無効になった。」と書き換える。server に待っている承認があれば、新しい投稿が別に出ている。
- 質問 (`question.requested`) は未対応である。#40 で扱う。

### 失敗の通知

server から `failure` を受け取ったら、投稿先に固定の文 (`応答の生成に失敗した。`) を送る。`detail` は server が出す人が読む文で、原因を追うために error の水準に載せる。Discord には出さない。

### 定期実行

server から受け取った `scheduler.triggered` のうち、`scheduler.id` が `<接頭辞>:` で始まるものだけを扱う。ほかの接頭辞の発火と、定義に無い名前の発火は無視する。`manual` の発火も `schedule` と同じに扱う。

- 定義に `conversation` が無ければ、一時的な会話 `<接頭辞>:sched:<名前>` を作り直して入力を送る。会話が残っていれば先に消し、`schedulers/general.md` と定義の `model`・`effort` で会話を作る。一時的な会話の応答は Discord に出ない。実行が終わったら会話を消す。入力の送信に失敗したときも会話を消す。
  - client が切断している間、または終了した後に実行が終わると、一時的な会話は server に残る。同じ定義の次の発火で消える。`once` の定義では次の発火が無いので、残り続ける。
- 定義に `conversation` があれば、その channel (thread を含む) の会話 `<接頭辞>:<channel ID>` へ入力を足す。設定は `conversations/` の側で決め、`schedulers/general.md` と定義の `model`・`effort` は使わない。入力の本文は Discord に投稿しない。送り先が category 等の送信できない channel なら、入力を送らず error のログを残す。
- 一時的な会話の実行が終わらないうちに同じ定義が発火したら、その発火は飛ばし、warn のログを残す。
  - 一時的な会話で承認や質問が求められると、答える場所が無いので、期限切れを待つ。その間の発火は飛ばす。期限の長さは server の設定で決まる。
  - ほかの client が一時的な会話を消すと、繋ぎ直すまで発火を飛ばす。
- `once` の定義は、`schedule` の発火で、イベントの `once` と手元の定義の `once` が両方 true なら md を消す。送信に失敗しても、発火を飛ばしても消す。`manual` では消さない。2 つの `once` が食い違うときは、server に定義が残りうるので消さず、warn のログを残す。設定ディレクトリに書き込み権限が要る。消せなければ error のログを出し、次の読み直しで登録し直される。
  - `once` の md を消す処理と `/todaimori reload` が重なると、reload が定義を server へ登録し直し、後の時刻にもう一度発火しうる。
- 切断中の発火は失われる。再接続しても取り戻さない。

### 終了

SIGINT・SIGTERM を受けたら、購読を閉じ、送信待ちの応答を最大 5 秒待ってから、Discord の接続を破棄する。5 秒で送り終えなかった分は捨てる。

### 切断中の応答

イベントの購読が切れている間に server が出した応答は、再接続しても受け取れない。投稿されないまま失われる。

### slash command

`/todaimori` の下に次のサブコマンドがある。応答は本人にだけ見える。

- `stop`: その場所の会話の実行を止める。thread の中で打った場合は、その thread の会話を止める。会話がまだ無ければ、その旨を返す。
- `reset`: その場所の会話を消して作り直し、文脈を空にする。確認は挟まず、打ったらすぐに消す。実行中なら止めてから消し、待っている入力も捨てる。thread の中で打った場合は、その thread の会話を、親 channel の thread 用の設定で作り直す。
- `reload`: 設定ディレクトリを読み直し、定期実行を server と揃え直す。読み込みに失敗した場合は、読み直す前の設定のまま動く。読み直しの最中に重ねて打つと、その旨を返す。結果として、会話の設定の件数、定期実行の登録・削除の件数、注意と警告を返す。`trigger: all` の設定が新しく入っても、発言の本文を受け取る設定は起動時に決まるので、反映には再起動が要る。
- `scheduler list`: この client の接頭辞の定期実行を、名前・`schedule`・繰り返しか 1 回限りかで一覧する。ほかの接頭辞の定義と、`input` は出さない。
- `scheduler trigger <name>`: 定期実行を今すぐ 1 回発火する。`name` には接頭辞を除いた名前を渡す。名前に使える文字は、英数字で始まり、英数字と `_`・`:`・`-` だけである。`once` の定義も、手での発火では消えない。発火を受けた client は、上の定期実行の節のとおりに入力を送る。

## ログ

標準出力に OTLP の JSON (OpenTelemetry の file exporter の形式) で出す。1 行が `LogsData` 1 つで、その中に `LogRecord` が 1 件入る。1 行の形、符号化、属性の名前、`exception.*` の載せ方は、server の [Issue #162](https://github.com/ansanloms/todaimori-server/issues/162) に従う。属性の一覧はここに写さない。

生の出力は機械向けである。人が読むときは `tee` と `jq` を通す。`otlp.jq` の式は Issue #162 に在る。

```sh
node src/main.ts | tee app.jsonl | jq -r -f otlp.jq
```

- `resource` の `service.name` は `todaimori-discord-client`。環境変数 `OTEL_SERVICE_NAME` で上書きできる。
- `scope` の `name` は `todaimori-discord-client` で、`OTEL_SERVICE_NAME` を設定しても変わらない。
- 出し方は `@opentelemetry/sdk-logs` を使い、1 行への直し方は `@opentelemetry/otlp-transformer` の `JsonLogsSerializer` に任せている。`otlp-transformer` は README に internal use only・experimental と明記されており、更新で形が変わりうる。出力の形は `src/logger.test.ts` で検査している。JS に OTLP の JSON を標準出力へ出す公式の exporter ([open-telemetry/opentelemetry-js#7228](https://github.com/open-telemetry/opentelemetry-js/issues/7228)) が出たら、置き換える。

### 水準

`LOG_LEVEL` で指定した水準以上を出す。順序は `ERROR` > `WARN` > `INFO` > `DEBUG` である。`severityText` は水準の名前、`severityNumber` は OTLP の標準で、`ERROR` が 17、`WARN` が 13、`INFO` が 9、`DEBUG` が 5 である。

| 水準    | 用途                                                                                          |
| ------- | --------------------------------------------------------------------------------------------- |
| `ERROR` | 処理が失敗した。bot の接続の失敗、handler の例外、投稿の失敗、終了処理の失敗など。            |
| `WARN`  | 続行できるが、注意が要る。イベントの破棄、投稿先を使えない場合、再接続、discord.js の警告。   |
| `INFO`  | 起動・接続など、運用で追う節目。                                                              |
| `DEBUG` | イベント 1 件ごとの記録。発言の本文のように私的な内容や秘密を含みうる値は、ここにだけ載せる。 |

直列化、記録の受け渡し (emit)、ロガーの初期化のどれかが失敗したときは、元の属性を載せず、失敗の理由を `todaimori.log.failure_message` に持つ `ERROR` の行が代わりに出る。初期化が失敗した場合は、以後の行がすべて代わりの行になる。

### 載せないもの

- bot token と、環境変数の値そのもの。どの水準でも載せない。
- イベントの購読先を出す `url.full` の属性には、userinfo と query を含めない。path までを出す。
- 発言の本文、AI の応答の本文、追加の指示 (`todaimori.conversation.system_prompt`)、定期実行の `input`、承認の `input`、拒否の理由 (承認の `comment`)、質問の答え。`DEBUG` でだけ載せ、ほかの水準では長さ (文字数) だけを載せる。
- 例外が持つ要求の body・header・URL。`err` として渡した例外から `exception.*` と `todaimori.exception.*` に開くが、`todaimori.exception.properties` に載せるのは、許可した名前 (`code`・`status`・`errno`・`syscall`・`method`) の string か有限の数値の property だけである。Error でない値 (`cause`・`err` 等) は、中身を開かず文字列にする。`exception.message` と `exception.stacktrace` は機微な値を含みうるので、例外のメッセージに本文を入れない。
