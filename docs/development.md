# src の構成と import の規則

`src/` は外部依存の境界でディレクトリを分ける。

- `discord/`: discord.js を使う処理。bot の接続、slash command、投稿、承認の表示。
- `server/`: `@ansanloms/todaimori-server` と server の API を使う処理。
- `bridge/`: Discord の発言を server への入力に変える処理。
- `settings/`: 設定ファイルの読み込みと解決。
- `testing/`: テストの補助。
- `main.ts`: 各ディレクトリを配線する。

ディレクトリ間の import は次の規則に従う。

1. `discord.js` を import してよいのは `src/discord/` だけ。
2. `@ansanloms/todaimori-server` を import してよいのは `src/server/` だけ。他のディレクトリが server の型を使うときは、`src/server/` が export する型を経由する。
3. `src/server/` は `src/discord/` と `src/bridge/` を import しない。
4. `src/discord/` は `src/server/` と `src/bridge/` を `import type` でだけ import してよい。
5. `src/bridge/` は `src/discord/` を `import type` でだけ import してよい。`src/bridge/` は `src/server/` を制限なく import してよい。
6. `src/main.ts` は全ディレクトリを配線する。規則 1・2 は `src/main.ts` にも掛かる。
7. `src/settings/` は `src/discord/`・`src/server/`・`src/bridge/` を import しない。

テスト (`*.test.ts`) にも同じ規則が掛かる。

`src/discord/` と `src/bridge/` では、型だけの import を `import type { X } from` の形で書く。`import { type X } from` の形は実行時に import 文が残り、規則 4・5 をすり抜けるので、import 元を問わず認めない。

規則は `.oxlintrc.json` の `no-restricted-imports` と `typescript/no-import-type-side-effects` が検査する。`npm run lint` で確かめられる。

`.oxlintrc.json` の `overrides` は、同じルールの設定を置き換える (ルートの設定とは合成しない)。禁止する import を足すときは、ルートの `rules` に加えて、該当する `overrides` にも書く。`no-restricted-imports` を持つ `overrides` は `src/discord/**`・`src/server/**`・`src/bridge/**`・`src/settings/**` の 4 つである。
