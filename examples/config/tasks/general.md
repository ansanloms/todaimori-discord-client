---
# 値は例である。実際に使うモデルと effort に置き換える。
model: example-model
effort: low
# 本文には次の変数を書ける。task を打った場所の値に置き換わる。
# {{discord.guild.id}} {{discord.guild.name}}
# {{discord.channel.id}} {{discord.channel.name}} {{discord.channel.type}}
# スレッドで打てば、親の channel の変数も使える。
# {{discord.channel.parent.id}} {{discord.channel.parent.name}}
# 上に無いキーは置き換えずにそのまま残る。
---

すべての task に共通する追加の指示をここに書く。
