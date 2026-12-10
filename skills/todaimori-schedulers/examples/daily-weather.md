---
# description は /todaimori scheduler trigger の候補に出る。1 行で書く。
description: 明日の天気を報告する
# cron は引用符で囲む。時刻帯は server の TZ である。
schedule: "0 18 * * *"
# mode を省くと ephemeral になる。毎回新しい一時的な会話で実行する。
# channel は投稿先である。省くと投稿しない。数字だけの値は引用符で囲む。
channel: "123456789012345678"
# general.md の値を、この定義だけ上書きする。
model: example-model-large
effort: medium
---

今日の天気を調べて、明日の天気と合わせて短く報告する。
