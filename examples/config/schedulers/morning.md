---
# cron は引用符で囲む。
schedule: "0 9 * * *"
# conversation は channel の既存の会話へ入力を足す。応答はその channel に投稿される。
# モデルや effort は conversations/ の設定が使われるので、ここには書けない。
mode: conversation
# ID は架空の値である。数字だけの値は引用符で囲んで文字列にする。スレッドの ID も書ける。
channel: "123456789012345678"
---

おはようと挨拶して、今日の予定を確認する。
