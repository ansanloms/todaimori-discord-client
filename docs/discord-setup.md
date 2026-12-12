# Discord 側の準備

bot を Discord に用意するときに要る scope・権限・intent・Developer Portal の設定を挙げる。Discord の仕様は公式ドキュメントに拠る。この client の挙動はコードに拠る。公式ドキュメントに記述が無い点は、実機で確かめた日付を添えるか、確かめていないと書く。

## 招待 (scope)

bot をサーバに入れるときの OAuth2 の scope は `bot` である。slash command の登録に要る `applications.commands` は `bot` に自動で含まれる。この client は slash command を `DISCORD_GUILD_ID` のギルドのコマンドとして登録する。

招待の URL には `scope=bot` と `permissions=<権限の整数>` を付ける。権限の整数は次の「権限」の値を使う。

公式: [OAuth2](https://discord.com/developers/docs/topics/oauth2)・[Application Commands](https://discord.com/developers/docs/interactions/application-commands)

## 権限

bot に要る権限は次の 5 つである。

| 権限                       | 値        | 用途                                                                                    |
| -------------------------- | --------- | --------------------------------------------------------------------------------------- |
| `VIEW_CHANNEL`             | `1 << 10` | チャンネルを見る。拒否されると、そのチャンネルのほかの権限も暗黙に拒否される。          |
| `SEND_MESSAGES`            | `1 << 11` | 応答・承認・質問・失敗の通知を投稿する。                                                |
| `SEND_MESSAGES_IN_THREADS` | `1 << 38` | スレッド (フォーラムの投稿を含む) で投稿する。スレッドでは `SEND_MESSAGES` が効かない。 |
| `CONNECT`                  | `1 << 20` | VC に入る (`/todaimori voice join`)。                                                   |
| `SPEAK`                    | `1 << 21` | VC で応答を読み上げる。                                                                 |

5 つの合計は `274881055744` である。スレッドで使わないなら `3148800` でよい。VC を使わないなら `CONNECT` と `SPEAK` は要らず、合計は `274877910016` (スレッドで使わないなら `3072`) になる。

権限は bot のロールで付けても、`@everyone` などほかのロールから得てもよい。権限を 0 にして招待し、ロールを 1 つも持たない bot が、`@everyone` の権限だけで動くことを 2026-12-01 に確かめた。

次の権限は要らない。

- `READ_MESSAGE_HISTORY`: 履歴を取得せず、返信 (reply) の形でも投稿しない。
- `ATTACH_FILES`・`EMBED_LINKS`: 添付も埋め込みも送らない。
- `MENTION_EVERYONE`: 投稿では `allowedMentions: { parse: [] }` で mention を無効にしている。入力 1 件の最初の応答の先頭で発話者を呼ぶときは、その 1 人だけを `users` に渡して通知し、本文中の mention は通知しない。発話者を呼ばない応答 (定期実行から送られた入力への応答や、同じ入力の 2 件目以降の応答) では、本文中の mention のうち `DISCORD_USER_ID` のユーザ宛てだけを通知する。`@everyone` とロールは常に無効のままにする。ユーザへの mention に権限は要らない。発話者が bot でも mention する。mention に応答する bot を許可ユーザ (`DISCORD_USER_ID`) に入れると、応答の応酬が続きうるので入れない。
- `MANAGE_MESSAGES`: 書き換えるのは自分の投稿だけである。自分の投稿の `content` と `components` は、投稿者自身が編集できる。

`MANAGE_THREADS` (`1 << 34`) は、次の場合にだけ要る。

- 招待されていない非公開スレッドを見る。
- ロックされたスレッドで投稿・編集する。

スレッドについて、公式ドキュメントには次の記述がある。

- アーカイブされたスレッドは、投稿すると自動で解除される (ロックされている場合を除く)。
- アーカイブされたスレッドの中の投稿は編集できない。
- 非公開スレッドの発言は、bot がスレッドのメンバーであるか、`MANAGE_THREADS` を持つ場合にだけ届く。

この記述のとおり、アーカイブされたスレッドでは承認と質問の投稿の書き換えが失敗する。2026-12-02 に REST API を直接呼んで、次のことを確かめた。

- アーカイブされたスレッドの中の投稿の編集は、HTTP 400 (code 50083、Thread is archived) で失敗する。`MANAGE_THREADS` の有無に関係しない。
- 入力中の表示は成功するが、アーカイブは解除されない。
- 投稿するとアーカイブが解除され、その後の編集は成功する。

この client は書き換えに失敗すると、ERROR のログを出すだけでやり直さない。承認を待っているスレッドがアーカイブされた後に承認が解決されると、承認の投稿はボタンが付いたまま残る。続く応答の投稿でアーカイブは解除される。この client を通して 2026-12-02 に確かめた。

ロックされたスレッドでは、`MANAGE_THREADS` を持たない bot の投稿が HTTP 403 (code 50001、Missing Access) で失敗する。編集は公式ドキュメントの記述と食い違った。公式ドキュメントは、ロックされたスレッドでは投稿も編集もできないと書いている。実際には、ロックされていてアーカイブされていないスレッドで、`MANAGE_THREADS` を持たない bot が自分の投稿を編集できた。どちらも 2026-12-02 に確かめた。

入力中の表示 (Trigger Typing Indicator) と、ボタンや select を付けた投稿に追加の権限が要るかは、公式ドキュメントに記述が無い。入力中の表示とボタンを付けた投稿には、追加の権限が要らないことを 2026-12-02 に確かめた。確かめたチャンネルでは、bot 個人の権限の上書きで上の 3 つだけを許可し、ほかをすべて拒否した。この client を通して、チャンネルの下のスレッドで、入力中の表示・応答の投稿・ボタンを付けた承認の投稿・その書き換えが成功した。チャンネルの直下では、入力中の表示と投稿が成功した。select を付けた質問の投稿は、この条件では確かめていない。

slash command とボタンなどの操作への応答は、interaction のトークンを使う webhook 経由で行う。チャンネルの権限は使わない。slash command を使う人の側には `USE_APPLICATION_COMMANDS` が要る。

添付は発言に付いた署名付きの URL から認証なしで取得する。

公式: [Permissions](https://discord.com/developers/docs/topics/permissions)・[Threads](https://discord.com/developers/docs/topics/threads)・[Message](https://discord.com/developers/docs/resources/message)・[Receiving and Responding](https://discord.com/developers/docs/interactions/receiving-and-responding)

## Gateway の intent

常に `GUILDS`・`GUILD_MESSAGES`・`GUILD_VOICE_STATES` を指定する。`GUILDS` はギルド・チャンネル・スレッド・ロールのイベントに、`GUILD_MESSAGES` は発言のイベントに、`GUILD_VOICE_STATES` は VC の状態 (実行者がどの VC にいるか) のイベントに対応する。いずれも privileged intent ではない。

設定のどれか (`general.md`・`vc.md`・チャンネルやスレッドの個別ファイル) が `trigger: all` のときだけ、`MESSAGE_CONTENT` も指定する。`trigger: mention` だけなら指定しない。

`MESSAGE_CONTENT` は privileged intent である。指定する場合は、Developer Portal の Bot のページの「Privileged Gateway Intents」で Message Content Intent を有効にする。有効にしないと、Discord が close code 4014 (Disallowed intent(s)) で接続を閉じ、bot は起動できない。無効のまま `trigger: all` で起動して 4014 になることを、2026-12-01 に確かめた。

`MESSAGE_CONTENT` を指定しないと、Discord は `content`・`embeds`・`attachments`・`components`・`poll` を空にして渡す。次の発言は例外で、空にしない。

- bot が送った発言
- bot との DM
- bot が mention された発言
- メッセージのコンテキストメニューコマンドの対象

mention された発言に、bot のロールへの mention は含まれない。公式ドキュメントに記述は無く、2026-12-02 に確かめた。`MESSAGE_CONTENT` を指定しない bot には、その bot のロールへの mention だけを含む発言が、`mention_roles` にロールが入り、`content` は空の状態で届いた。同じ条件で、bot 自身への mention を含む発言は `content` が入って届いた。

このため `trigger: mention` だけの設定では、この client はロールへの mention で呼ばれた発言を mention されたと判定するが、本文は空で受け取る。

利用者が 10,000 未満のアプリは、Developer Portal で有効にするだけで Message Content Intent を使える。検証済みのアプリは承認も要る (100 以上のサーバに入るアプリは検証が必須)。この client は 1 つのギルドで使う作りなので、Portal のスイッチだけで足りる。

公式: [Gateway](https://discord.com/developers/docs/events/gateway)・[Opcodes and Status Codes](https://discord.com/developers/docs/topics/opcodes-and-status-codes)

## そのほかの設定

- bot のロール: mention の判定では、bot 自身への mention に加えて、bot のロール (Discord が bot ごとに作る managed role) への mention も見る。bot のロールが無いサーバでは、ロールへの mention を判定しない。
  - 2026-12-01 に確かめたところ、権限を 0 にして招待した bot にはロールが無く、権限を付けて招待した別の bot にはロールがあった。ロールが作られる条件は、公式ドキュメントに記述が無い。条件そのものは確かめていない。理由: 確かめるには bot を招待し直す必要があり、ロールへの mention を使う予定が無い。
  - ロールへの mention を使いたいなら、この観測に従って、権限を付けて招待する。ただし `MESSAGE_CONTENT` を指定しないと、ロールへの mention で呼ばれた発言の本文は空で届く (「Gateway の intent」を参照)。
- Public Bot: Developer Portal の Bot のページの Public Bot が有効だと、アプリの所有者以外も bot を自分のサーバへ招待できる。この client は `DISCORD_GUILD_ID` のギルドの発言と操作しか受け付けないので、ほかのサーバに招待されても応答しない。それでも、個人で使うなら無効にしておく。
- Requires OAuth2 Code Grant: 有効にすると、bot の招待に OAuth2 のコード付与の完了が要る。無効のままにする。

公式: [Application](https://discord.com/developers/docs/resources/application)

## 再起動

`/todaimori restart` は、client を終了コード 1 で終えるだけである。再び起動するのは docker の restart policy の仕事なので、restart policy が要る。

- 推奨は `restart: unless-stopped` である。終了コードによらず再起動する。
- `on-failure` も終了コード 1 で再起動する。ただし `on-failure:N` のように再試行の上限を付けると、その回数に達した時点で Docker は再起動をやめる (Compose の restart の仕様: 再起動の再試行回数を任意で制限できる)。`/todaimori restart` のたびに、再試行の回数を 1 回消費するかもしれない。
- Docker の docs では、restart policy はコンテナの起動が成功した後でないと効かないとされ、起動の成功は 10 秒以上動いたことを指す。
- 直せないもの: client が固まった、または Discord から切れた (command が届かない) 場合、server の再起動、起動から 10 秒以内に落ちる場合 (上の項)。これらは、ホストで `docker compose restart` などを実行する。

公式: [Compose の restart](https://docs.docker.com/reference/compose-file/services/#restart)・[コンテナの自動起動](https://docs.docker.com/engine/containers/start-containers-automatically/)

## 機能ごとの一覧

| 機能                                  | scope                                      | 権限                                              | intent                                           | Developer Portal                                        |
| ------------------------------------- | ------------------------------------------ | ------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| ログイン                              | `bot`                                      | —                                                 | `GUILDS`・`GUILD_MESSAGES`・`GUILD_VOICE_STATES` | bot の token                                            |
| 発言の受信 (`trigger: mention`)       | `bot`                                      | `VIEW_CHANNEL` (注)                               | `GUILD_MESSAGES`                                 | —                                                       |
| 発言の受信 (`trigger: all`)           | `bot`                                      | `VIEW_CHANNEL` (注)                               | `GUILD_MESSAGES`・`MESSAGE_CONTENT`              | Message Content Intent を有効にする                     |
| 応答・失敗の通知の投稿                | `bot`                                      | `VIEW_CHANNEL`・`SEND_MESSAGES`                   | —                                                | —                                                       |
| 最初の応答での発話者への mention      | `bot`                                      | 投稿と同じ (mention に権限は要らない)             | —                                                | —                                                       |
| スレッドでの投稿                      | `bot`                                      | `VIEW_CHANNEL`・`SEND_MESSAGES_IN_THREADS`        | `GUILDS`                                         | —                                                       |
| 入力中の表示                          | `bot`                                      | 投稿と同じ                                        | —                                                | —                                                       |
| 承認・質問の投稿と書き換え            | `bot`                                      | 投稿と同じ                                        | —                                                | —                                                       |
| slash command・ボタンなどの操作       | `applications.commands` (`bot` に含まれる) | bot には不要。使う人に `USE_APPLICATION_COMMANDS` | —                                                | —                                                       |
| 添付の受信                            | `bot`                                      | —                                                 | `trigger: all` なら `MESSAGE_CONTENT`            | `trigger: all` なら Message Content Intent を有効にする |
| VC への出入り (`voice join`・`leave`) | `bot`                                      | `VIEW_CHANNEL`・`CONNECT`                         | `GUILD_VOICE_STATES`                             | —                                                       |
| VC での応答の読み上げ                 | `bot`                                      | `VIEW_CHANNEL`・`CONNECT`・`SPEAK`                | `GUILD_VOICE_STATES`                             | —                                                       |
| ロールへの mention の判定             | `bot`                                      | bot のロールがあること                            | `GUILDS`                                         | —                                                       |

注: 公式ドキュメントで、発言のイベントの節に要る権限を明記した文は無い。`VIEW_CHANNEL` の説明が「テキストチャンネルの発言を読む」ことを含み、見えないスレッドは Gateway で通知されないとあるので、要ると読んでいる。
