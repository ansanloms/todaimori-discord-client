---
# description は /todaimori scheduler trigger の候補に出る。1 行で書く。
description: 明日の天気を報告する
# cron は引用符で囲む。
schedule: "0 18 * * *"
# mode を省くと ephemeral になる。毎回新しい一時的な会話で実行する。
# channel を書くと、応答と承認・質問がその channel に投稿される。書かなければ投稿されない。
channel: "123456789012345678"
---

今日の天気を調べて、明日の天気と合わせて短く報告する。
