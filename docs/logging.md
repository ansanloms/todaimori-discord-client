# ログ

標準出力に OTLP の JSON (OpenTelemetry の file exporter の形式) で出す。1 行が `LogsData` 1 つで、その中に `LogRecord` が 1 件入る。1 行の形、符号化、`exception.*` の載せ方は、server の [Issue #162](https://github.com/ansanloms/todaimori-server/issues/162) (閉じている) に従う。client の属性の一覧は `src/logger.ts` の `LogAttributes` が正本で、ここには写さない。名前の規則は、OpenTelemetry の semantic conventions に、意味がそのまま合う Stable の名前が在れば、それを使い (`http.response.status_code`・`url.full`・`exception.*`)、無いものは `todaimori.` を接頭辞にする。Discord 由来は `todaimori.discord.*` にし、小文字で `.` により名前空間を分け、複数語は snake_case にする。件数は `_count`、ミリ秒は `_ms` で終える。

生の出力は機械向けである。人が読むときは `tee` と `jq` を通す。`otlp.jq` の式は Issue #162 に在る。

```sh
node src/main.ts | tee app.jsonl | jq -r -f otlp.jq
```

- `resource` の `service.name` は `todaimori-discord-client`。環境変数 `OTEL_SERVICE_NAME` で上書きできる。
- `scope` の `name` は `todaimori-discord-client` で、`OTEL_SERVICE_NAME` を設定しても変わらない。
- 出し方は `@opentelemetry/sdk-logs` を使い、1 行への直し方は `@opentelemetry/otlp-transformer` の `JsonLogsSerializer` に任せている。`otlp-transformer` は README に internal use only・experimental と明記されており、更新で形が変わりうる。出力の形は `src/logger.test.ts` で検査している。JS に OTLP の JSON を標準出力へ出す公式の exporter ([open-telemetry/opentelemetry-js#7228](https://github.com/open-telemetry/opentelemetry-js/issues/7228)) が出たら、置き換える。

## 水準

`LOG_LEVEL` で指定した水準以上を出す。順序は `ERROR` > `WARN` > `INFO` > `DEBUG` である。`severityText` は水準の名前、`severityNumber` は OTLP の標準で、`ERROR` が 17、`WARN` が 13、`INFO` が 9、`DEBUG` が 5 である。

| 水準    | 用途                                                                                                                                                              |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERROR` | 処理が失敗した。bot の接続の失敗、handler の例外、投稿の失敗、終了処理の失敗など。                                                                                |
| `WARN`  | 続行できるが、注意が要る。イベントの破棄、投稿先を使えない場合、再接続、discord.js の警告。                                                                       |
| `INFO`  | 起動・接続など、運用で追う節目。                                                                                                                                  |
| `DEBUG` | イベント 1 件ごとの記録。受け取った発言と、送らなかった理由 (mention が無い等) の判定を含む。発言の本文のように私的な内容や秘密を含みうる値は、ここにだけ載せる。 |

直列化、記録の受け渡し (emit)、ロガーの初期化のどれかが失敗したときは、元の属性を載せず、失敗の理由を `todaimori.log.failure_message` に持つ `ERROR` の行が代わりに出る。初期化が失敗した場合は、以後の行がすべて代わりの行になる。

## 載せないもの

- bot token と、環境変数の値そのもの。どの水準でも載せない。
- イベントの購読先を出す `url.full` の属性には、userinfo と query を含めない。path までを出す。
- 発言の本文、AI の応答の本文、追加の指示 (`todaimori.conversation.system_prompt`)、定期実行の `input`、承認の `input`、拒否の理由 (承認の `comment`)、質問の答え。`DEBUG` でだけ載せ、ほかの水準では長さ (文字数) だけを載せる。
- 例外が持つ要求の body・header・URL。`err` として渡した例外から `exception.*` と `todaimori.exception.*` に開くが、`todaimori.exception.properties` に載せるのは、許可した名前 (`code`・`status`・`errno`・`syscall`・`method`) の string か有限の数値の property だけである。Error でない値 (`cause`・`err` 等) は、中身を開かず文字列にする。`exception.message` と `exception.stacktrace` は機微な値を含みうるので、例外のメッセージに本文を入れない。
