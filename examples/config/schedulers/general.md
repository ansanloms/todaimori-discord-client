---
# 値は例である。実際に使うモデルと effort に置き換える。
model: example-model
effort: low
# 本文には次の変数を書ける。mode: ephemeral の定期実行で channel を書かなければ、guild の変数だけが使える。
# {{discord.guild.id}} {{discord.guild.name}}
# channel を書いた場合は、次の変数も使える。スレッドなら親の channel の変数も加わる。
# {{discord.channel.id}} {{discord.channel.name}} {{discord.channel.type}}
# {{discord.channel.parent.id}} {{discord.channel.parent.name}}
# 上に無いキーは置き換えずにそのまま残る。
---

すべての定期実行に共通する追加の指示をここに書く。
