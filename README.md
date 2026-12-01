# todaimori-discord-client

## 環境変数

| 変数                   | 必須 | 既定値                  | 内容                                                                                                                                                            |
| ---------------------- | ---- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`        | 必須 | なし                    | Discord の bot token。未設定なら起動しない。                                                                                                                    |
| `TODAIMORI_SERVER_URL` | 任意 | `http://127.0.0.1:3000` | todaimori-server の URL。http または https の URL に限る。                                                                                                      |
| `TODAIMORI_CONFIG_DIR` | 必須 | なし                    | 設定ディレクトリ (`conversations/` と `schedulers/` を置く場所) のパス。未設定なら起動しない。                                                                  |
| `TODAIMORI_ID_PREFIX`  | 任意 | `discord`               | server の会話 ID に付ける接頭辞。英数字で始まり、英数字・`_`・`-` だけを使える。                                                                                |
| `DISCORD_GUILD_ID`     | 必須 | なし                    | 対象の Discord サーバ (guild) の ID。数字だけの文字列。未設定なら起動しない。                                                                                   |
| `DISCORD_USER_ID`      | 必須 | なし                    | bot を操作する Discord ユーザの ID。bot の ID も指定できる。client 自身の発言は、この設定に関わらず入力として扱わない。数字だけの文字列。未設定なら起動しない。 |
| `LOG_LEVEL`            | 任意 | `INFO`                  | ログの水準の下限。`ERROR`・`WARN`・`INFO`・`DEBUG` のいずれか。大文字と小文字は区別しない。                                                                     |
| `OTEL_SERVICE_NAME`    | 任意 | なし                    | ログの `service.name` を上書きする。未設定なら `todaimori-discord-client`。                                                                                     |

空文字は未設定と同じに扱う。不正な値なら起動を止める。

`DISCORD_USER_ID` に bot の ID を指定するときは、次の点に注意する。

- slash command・承認・質問の操作も、同じ ID のユーザだけに許す。bot の ID を指定すると、人間はこれらを操作できない。
- この client の発言に自動で応答する bot を指定しない。互いの発言を入力にして、応答し続ける。
- client 自身の ID を指定しない。自分の発言は入力として扱わず、ほかの発言は許可されないので、発言を一切受け付けなくなる。

## Discord 側の準備

bot を Discord に用意するときに要る scope・権限・intent・Developer Portal の設定を挙げる。Discord の仕様は公式ドキュメントに拠る。この client の挙動はコードに拠る。公式ドキュメントに記述が無い点は、実機で確かめた日付を添えるか、確かめていないと書く。

### 招待 (scope)

bot をサーバに入れるときの OAuth2 の scope は `bot` である。slash command の登録に要る `applications.commands` は `bot` に自動で含まれる。この client は slash command を `DISCORD_GUILD_ID` のギルドのコマンドとして登録する。

招待の URL には `scope=bot` と `permissions=<権限の整数>` を付ける。権限の整数は次の「権限」の値を使う。

公式: [OAuth2](https://discord.com/developers/docs/topics/oauth2)・[Application Commands](https://discord.com/developers/docs/interactions/application-commands)

### 権限

bot に要る権限は次の 3 つである。

| 権限                       | 値        | 用途                                                                                    |
| -------------------------- | --------- | --------------------------------------------------------------------------------------- |
| `VIEW_CHANNEL`             | `1 << 10` | チャンネルを見る。拒否されると、そのチャンネルのほかの権限も暗黙に拒否される。          |
| `SEND_MESSAGES`            | `1 << 11` | 応答・承認・質問・失敗の通知を投稿する。                                                |
| `SEND_MESSAGES_IN_THREADS` | `1 << 38` | スレッド (フォーラムの投稿を含む) で投稿する。スレッドでは `SEND_MESSAGES` が効かない。 |

3 つの合計は `274877910016` である。スレッドで使わないなら `3072` でよい。

権限は bot のロールで付けても、`@everyone` などほかのロールから得てもよい。権限を 0 にして招待し、ロールを 1 つも持たない bot が、`@everyone` の権限だけで動くことを 2026-12-01 に確かめた。

次の権限は要らない。

- `READ_MESSAGE_HISTORY`: 履歴を取得せず、返信 (reply) の形でも投稿しない。
- `ATTACH_FILES`・`EMBED_LINKS`: 添付も埋め込みも送らない。
- `MENTION_EVERYONE`: 投稿では `allowedMentions: { parse: [] }` で mention を無効にしている。
- `MANAGE_MESSAGES`: 書き換えるのは自分の投稿だけである。自分の投稿の `content` と `components` は、投稿者自身が編集できる。

`MANAGE_THREADS` (`1 << 34`) は、次の場合にだけ要る。

- 招待されていない非公開スレッドを見る。
- ロックされたスレッドで投稿・編集する。

スレッドについて、公式ドキュメントには次の記述がある。

- アーカイブされたスレッドは、投稿すると自動で解除される (ロックされている場合を除く)。
- アーカイブされたスレッドの中の投稿は編集できない。
- 非公開スレッドの発言は、bot がスレッドのメンバーであるか、`MANAGE_THREADS` を持つ場合にだけ届く。

この記述から、アーカイブされたスレッドでは承認と質問の投稿の書き換えが失敗するはずである。実機では確かめていない。

入力中の表示 (Trigger Typing Indicator) と、ボタンや select を付けた投稿に追加の権限が要るかは、公式ドキュメントに記述が無い。上の 3 つを持つ bot で、どちらも動くことを 2026-12-01 に確かめた。ただし、その bot は `@everyone` 経由でほかの権限も持っていたので、3 つだけで足りることの確認にはなっていない。

slash command とボタンなどの操作への応答は、interaction のトークンを使う webhook 経由で行う。チャンネルの権限は使わない。slash command を使う人の側には `USE_APPLICATION_COMMANDS` が要る。

添付は発言に付いた署名付きの URL から認証なしで取得する。

公式: [Permissions](https://discord.com/developers/docs/topics/permissions)・[Threads](https://discord.com/developers/docs/topics/threads)・[Message](https://discord.com/developers/docs/resources/message)・[Receiving and Responding](https://discord.com/developers/docs/interactions/receiving-and-responding)

### Gateway の intent

常に `GUILDS` と `GUILD_MESSAGES` を指定する。`GUILDS` はギルド・チャンネル・スレッド・ロールのイベントに、`GUILD_MESSAGES` は発言のイベントに対応する。どちらも privileged intent ではない。

設定のどれか (`general.md`・チャンネルやスレッドの個別ファイル) が `trigger: all` のときだけ、`MESSAGE_CONTENT` も指定する。`trigger: mention` だけなら指定しない。

`MESSAGE_CONTENT` は privileged intent である。指定する場合は、Developer Portal の Bot のページの「Privileged Gateway Intents」で Message Content Intent を有効にする。有効にしないと、Discord が close code 4014 (Disallowed intent(s)) で接続を閉じ、bot は起動できない。無効のまま `trigger: all` で起動して 4014 になることを、2026-12-01 に確かめた。

`MESSAGE_CONTENT` を指定しないと、Discord は `content`・`embeds`・`attachments`・`components`・`poll` を空にして渡す。次の発言は例外で、空にしない。

- bot が送った発言
- bot との DM
- bot が mention された発言
- メッセージのコンテキストメニューコマンドの対象

mention された発言に、bot のロールへの mention が含まれるかは、公式ドキュメントに記述が無い。確かめてもいない。

利用者が 10,000 未満のアプリは、Developer Portal で有効にするだけで Message Content Intent を使える。検証済みのアプリは承認も要る (100 以上のサーバに入るアプリは検証が必須)。この client は 1 つのギルドで使う作りなので、Portal のスイッチだけで足りる。

公式: [Gateway](https://discord.com/developers/docs/events/gateway)・[Opcodes and Status Codes](https://discord.com/developers/docs/topics/opcodes-and-status-codes)

### そのほかの設定

- bot のロール: mention の判定では、bot 自身への mention に加えて、bot のロール (Discord が bot ごとに作る managed role) への mention も見る。bot のロールが無いサーバでは、ロールへの mention を判定しない。
  - 2026-12-01 に確かめたところ、権限を 0 にして招待した bot にはロールが無く、権限を付けて招待した別の bot にはロールがあった。ロールが作られる条件は、公式ドキュメントに記述が無い。
  - ロールへの mention を使いたいなら、この観測に従って、権限を付けて招待する。
- Public Bot: Developer Portal の Bot のページの Public Bot が有効だと、アプリの所有者以外も bot を自分のサーバへ招待できる。この client は `DISCORD_GUILD_ID` のギルドの発言と操作しか受け付けないので、ほかのサーバに招待されても応答しない。それでも、個人で使うなら無効にしておく。
- Requires OAuth2 Code Grant: 有効にすると、bot の招待に OAuth2 のコード付与の完了が要る。無効のままにする。

公式: [Application](https://discord.com/developers/docs/resources/application)

### 機能ごとの一覧

| 機能                            | scope                                      | 権限                                              | intent                                | Developer Portal                                        |
| ------------------------------- | ------------------------------------------ | ------------------------------------------------- | ------------------------------------- | ------------------------------------------------------- |
| ログイン                        | `bot`                                      | —                                                 | `GUILDS`・`GUILD_MESSAGES`            | bot の token                                            |
| 発言の受信 (`trigger: mention`) | `bot`                                      | `VIEW_CHANNEL` (注)                               | `GUILD_MESSAGES`                      | —                                                       |
| 発言の受信 (`trigger: all`)     | `bot`                                      | `VIEW_CHANNEL` (注)                               | `GUILD_MESSAGES`・`MESSAGE_CONTENT`   | Message Content Intent を有効にする                     |
| 応答・失敗の通知の投稿          | `bot`                                      | `VIEW_CHANNEL`・`SEND_MESSAGES`                   | —                                     | —                                                       |
| スレッドでの投稿                | `bot`                                      | `VIEW_CHANNEL`・`SEND_MESSAGES_IN_THREADS`        | `GUILDS`                              | —                                                       |
| 入力中の表示                    | `bot`                                      | 投稿と同じ (追加の権限は確かめていない)           | —                                     | —                                                       |
| 承認・質問の投稿と書き換え      | `bot`                                      | 投稿と同じ                                        | —                                     | —                                                       |
| slash command・ボタンなどの操作 | `applications.commands` (`bot` に含まれる) | bot には不要。使う人に `USE_APPLICATION_COMMANDS` | —                                     | —                                                       |
| 添付の受信                      | `bot`                                      | —                                                 | `trigger: all` なら `MESSAGE_CONTENT` | `trigger: all` なら Message Content Intent を有効にする |
| ロールへの mention の判定       | `bot`                                      | bot のロールがあること                            | `GUILDS`                              | —                                                       |

注: 公式ドキュメントで、発言のイベントの節に要る権限を明記した文は無い。`VIEW_CHANNEL` の説明が「テキストチャンネルの発言を読む」ことを含み、見えないスレッドは Gateway で通知されないとあるので、要ると読んでいる。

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

### 質問

server から `question.requested` を受け取ったら、会話 ID に対応する channel または thread へ、select とボタン付きの投稿を 1 件出す。投稿先の決め方と、投稿できない場合の扱いは承認と同じである。`<接頭辞>:sched:` で始まる定期実行の会話の質問は出さない。期限切れに任せる。

投稿は上から、見出し、期限、問いごとの `header`・本文・今の答え (未回答・選んだ選択肢・入れた文) の順に並ぶ。本文は 2000 文字に収め、長い本文は問いごとに切り詰める。問いごとに select が 1 つ付き、末尾にボタンが並ぶ。

| 部品     | 意味                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------- |
| select   | その問いの選択肢を選ぶ。選ぶだけでは server へ送らず、投稿の「今の答え」を書き換える。               |
| 送信     | 今の答えを server へ送る。答えていない問いがあれば、その問いを挙げて断り、送らない。                 |
| 自由入力 | 問いごとの入力欄を開く。選択肢に無い答えを書ける。空白だけの入力は入れなかったものとして扱う。       |
| 断る     | 理由を入力する欄を開く。送ると質問を断る。理由は任意で、空白だけなら付けずに送る。未回答でも断れる。 |

- 選択と自由入力の関係は問いの種類で決まる。単一選択の問いは、後に行った操作を優先する (選ぶと入力した文が消え、文を入れると選択が消える。空の入力では選択を消さない)。複数選択の問いは、選択と文を併用できる。
- 複数選択の select は、選んだ選択肢を 0 個に戻せる設定で出す。
- 解決したら、投稿を結果の表示に書き換えてボタンを外す。答えた場合は問いごとの答え、断った場合は理由、期限切れ・打ち切りはその旨を書く。別の client が先に答えた場合も、`question.resolved`・`question.rejected` で同じに片付く。
- 答えの送信の結果は、押した利用者にだけ見える形で知らせる。成功したときは何も出さない。答えを送れなかったときは部品を残し、自動では送り直さない。送り直すには押し直す。
- server が 404 を返したら (既に答えが出た、期限が切れた、打ち切られた)、投稿を「この投稿は無効になった。」に書き換えて部品を外す。後から解決のイベントが届けば、結果の表示で上書きする。
- 投稿の対応表と入力中の答えはメモリだけに持つ。再起動すると空になり、再起動の前の投稿は残る。その投稿の部品を操作すると、部品を外して「この投稿は無効になった。」と書き換える。server に待っている質問があれば、新しい投稿が別に出ている。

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
- `status`: その場所の会話の状態 (待機中・実行中・答え待ち)、待っている承認と質問の件数、解決した `model`・`effort`・`trigger`、読んだ設定のファイルを返す。状態はこの client がイベントから組み立てた手元の見え方で、server へは問い合わせない。追加の指示の本文は出さず、ファイルのパスだけを出す。`trigger: all` の設定があるのに発言の本文を受け取る設定が入っていない場合は、再起動が要る旨も出す。
- `scheduler list`: この client の接頭辞の定期実行を、名前・`schedule`・繰り返しか 1 回限りかで一覧する。ほかの接頭辞の定義と、`input` は出さない。
- `scheduler trigger <name>`: 定期実行を今すぐ 1 回発火する。`name` には接頭辞を除いた名前を渡す。名前に使える文字は、英数字で始まり、英数字と `_`・`:`・`-` だけである。`once` の定義も、手での発火では消えない。発火を受けた client は、上の定期実行の節のとおりに入力を送る。

## ログ

標準出力に OTLP の JSON (OpenTelemetry の file exporter の形式) で出す。1 行が `LogsData` 1 つで、その中に `LogRecord` が 1 件入る。1 行の形、符号化、`exception.*` の載せ方は、server の [Issue #162](https://github.com/ansanloms/todaimori-server/issues/162) (閉じている) に従う。client の属性の一覧は `src/logger.ts` の `LogAttributes` が正本で、ここには写さない。名前の規則は、OpenTelemetry の semantic conventions に、意味がそのまま合う Stable の名前が在れば、それを使い (`http.response.status_code`・`url.full`・`exception.*`)、無いものは `todaimori.` を接頭辞にする。Discord 由来は `todaimori.discord.*` にし、小文字で `.` により名前空間を分け、複数語は snake_case にする。件数は `_count`、ミリ秒は `_ms` で終える。

生の出力は機械向けである。人が読むときは `tee` と `jq` を通す。`otlp.jq` の式は Issue #162 に在る。

```sh
node src/main.ts | tee app.jsonl | jq -r -f otlp.jq
```

- `resource` の `service.name` は `todaimori-discord-client`。環境変数 `OTEL_SERVICE_NAME` で上書きできる。
- `scope` の `name` は `todaimori-discord-client` で、`OTEL_SERVICE_NAME` を設定しても変わらない。
- 出し方は `@opentelemetry/sdk-logs` を使い、1 行への直し方は `@opentelemetry/otlp-transformer` の `JsonLogsSerializer` に任せている。`otlp-transformer` は README に internal use only・experimental と明記されており、更新で形が変わりうる。出力の形は `src/logger.test.ts` で検査している。JS に OTLP の JSON を標準出力へ出す公式の exporter ([open-telemetry/opentelemetry-js#7228](https://github.com/open-telemetry/opentelemetry-js/issues/7228)) が出たら、置き換える。

### 水準

`LOG_LEVEL` で指定した水準以上を出す。順序は `ERROR` > `WARN` > `INFO` > `DEBUG` である。`severityText` は水準の名前、`severityNumber` は OTLP の標準で、`ERROR` が 17、`WARN` が 13、`INFO` が 9、`DEBUG` が 5 である。

| 水準    | 用途                                                                                                                                                              |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERROR` | 処理が失敗した。bot の接続の失敗、handler の例外、投稿の失敗、終了処理の失敗など。                                                                                |
| `WARN`  | 続行できるが、注意が要る。イベントの破棄、投稿先を使えない場合、再接続、discord.js の警告。                                                                       |
| `INFO`  | 起動・接続など、運用で追う節目。                                                                                                                                  |
| `DEBUG` | イベント 1 件ごとの記録。受け取った発言と、送らなかった理由 (mention が無い等) の判定を含む。発言の本文のように私的な内容や秘密を含みうる値は、ここにだけ載せる。 |

直列化、記録の受け渡し (emit)、ロガーの初期化のどれかが失敗したときは、元の属性を載せず、失敗の理由を `todaimori.log.failure_message` に持つ `ERROR` の行が代わりに出る。初期化が失敗した場合は、以後の行がすべて代わりの行になる。

### 載せないもの

- bot token と、環境変数の値そのもの。どの水準でも載せない。
- イベントの購読先を出す `url.full` の属性には、userinfo と query を含めない。path までを出す。
- 発言の本文、AI の応答の本文、追加の指示 (`todaimori.conversation.system_prompt`)、定期実行の `input`、承認の `input`、拒否の理由 (承認の `comment`)、質問の答え。`DEBUG` でだけ載せ、ほかの水準では長さ (文字数) だけを載せる。
- 例外が持つ要求の body・header・URL。`err` として渡した例外から `exception.*` と `todaimori.exception.*` に開くが、`todaimori.exception.properties` に載せるのは、許可した名前 (`code`・`status`・`errno`・`syscall`・`method`) の string か有限の数値の property だけである。Error でない値 (`cause`・`err` 等) は、中身を開かず文字列にする。`exception.message` と `exception.stacktrace` は機微な値を含みうるので、例外のメッセージに本文を入れない。

## src の構成と import の規則

`src/` は外部依存の境界でディレクトリを分ける。

- `discord/`: discord.js を使う処理。bot の接続、slash command、投稿、承認の表示。
- `server/`: `@ansanloms/todaimori-server` と server の API を使う処理。
- `bridge/`: Discord の発言を server への入力に変える処理。
- `settings/`: 設定ファイルの読み込みと解決。
- `testing/`: テストの補助。
- `main.ts`: 各ディレクトリを配線する。

ディレクトリ間の import は次の規則に従う。

1. `discord.js` を import してよいのは `src/discord/` だけ。
2. `@ansanloms/todaimori-server` を import してよいのは `src/server/` だけ。他のディレクトリが server の型を使うときは、`src/server/` が export する型を経由する。
3. `src/server/` は `src/discord/` と `src/bridge/` を import しない。
4. `src/discord/` は `src/server/` と `src/bridge/` を `import type` でだけ import してよい。
5. `src/bridge/` は `src/discord/` を `import type` でだけ import してよい。`src/bridge/` は `src/server/` を制限なく import してよい。
6. `src/main.ts` は全ディレクトリを配線する。規則 1・2 は `src/main.ts` にも掛かる。
7. `src/settings/` は `src/discord/`・`src/server/`・`src/bridge/` を import しない。

テスト (`*.test.ts`) にも同じ規則が掛かる。

`src/discord/` と `src/bridge/` では、型だけの import を `import type { X } from` の形で書く。`import { type X } from` の形は実行時に import 文が残り、規則 4・5 をすり抜けるので、import 元を問わず認めない。

規則は `.oxlintrc.json` の `no-restricted-imports` と `typescript/no-import-type-side-effects` が検査する。`npm run lint` で確かめられる。

`.oxlintrc.json` の `overrides` は、同じルールの設定を置き換える (ルートの設定とは合成しない)。禁止する import を足すときは、ルートの `rules` に加えて、該当する `overrides` にも書く。`no-restricted-imports` を持つ `overrides` は `src/discord/**`・`src/server/**`・`src/bridge/**`・`src/settings/**` の 4 つである。
