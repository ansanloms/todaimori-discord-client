# todaimori-discord-client

todaimori-server を Discord から使うための client。許可された Discord の発言を会話への入力として server へ送り、server の応答を Discord に投稿する。

## 起動

1. Node のバージョンを `.node-version` に合わせる。
2. `npm ci` で依存を入れる。
3. `.env.example` を `.env` に写して、値を入れる。
4. 設定ディレクトリを用意する。見本は `examples/config/` にある。
5. `npm start` で起動する。

bot を Discord に用意する手順は [docs/discord-setup.md](docs/discord-setup.md) を見る。

環境変数は `.env.example` を見る。

## ドキュメント

- [docs/discord-setup.md](docs/discord-setup.md): Discord 側の準備 (scope・権限・intent・Developer Portal の設定)
- [docs/behavior.md](docs/behavior.md): 動作 (発言の入力、応答の投稿、承認、質問、定期実行、slash command)
- [docs/logging.md](docs/logging.md): ログの形式、水準、載せないもの
- [docs/development.md](docs/development.md): src の構成と import の規則、E2E 試験の手順
