---
# 値は例である。実際に使うモデルと effort に置き換える。
model: example-model
effort: medium
# all は全発言に、mention は bot へのメンションだけに反応する。
trigger: mention
# 本文には次の変数を書ける。会話ごとに置き換えて server へ送る。
# {{discord.guild.id}} {{discord.guild.name}}
# {{discord.channel.id}} {{discord.channel.name}} {{discord.channel.type}} (text か thread。thread では thread 自身を指す)
# {{discord.channel.parent.id}} {{discord.channel.parent.name}} (thread の親 channel。親がある thread だけ)
# 上に無いキーは置き換えずにそのまま残る。
---

すべての会話に共通する追加の指示をここに書く。
