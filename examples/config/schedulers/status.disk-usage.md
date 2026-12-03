---
# cron は引用符で囲む。
schedule: "0 9 * * *"
# command は本文をシェルコマンドとして client のホストで実行する。LLM も会話も使わない。
# 本文は `sh -c` で実行する。image には sh と coreutils しか無いので、それ以外のコマンドは使えない。
# 作業ディレクトリは設定ディレクトリ (image では /config) になる。
# 実行するコマンドの文は、この本文から読む。server からは読まない。ただし本文は server にも input として登録される。
# server の API で定期実行を発火できる者は、このコマンドをいつでも実行させられる。
# 子プロセスは client の環境変数 (DISCORD_TOKEN を含む) をそのまま継承する。設定ディレクトリに書ける者は client と同じだけ信用される。
# model と effort は書けない。
mode: command
# ID は架空の値である。stdout を投稿する channel で、書かなければ投稿しない。
# 終了コードが 0 でないときや時間切れのときは、channel があれば失敗を通知する。
channel: "123456789012345678"
# 打ち切るまでの秒数。正の整数で、省くと 300 秒になる。
timeout: 30
---

df -h /
