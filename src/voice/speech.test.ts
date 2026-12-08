import assert from "node:assert/strict";
import { test } from "node:test";
import { splitForSpeech } from "./speech.ts";

test("文末の記号と改行で区切り、記号は文に残す", () => {
  assert.deepEqual(
    splitForSpeech("おはよう。元気か？うん!\nそうか?!\n\n以上"),
    ["おはよう。", "元気か？", "うん!", "そうか?!", "以上"],
  );
});

test("空の文と空白だけの行は捨てる", () => {
  assert.deepEqual(splitForSpeech("  \n\n   "), []);
  assert.deepEqual(splitForSpeech(""), []);
});

test("URL を落とす", () => {
  assert.deepEqual(splitForSpeech("見ろ https://example.com/a?b=1 これだ。"), [
    "見ろ  これだ。",
  ]);
  assert.deepEqual(splitForSpeech("http://example.com"), []);
});

test("コードブロックを落とす", () => {
  assert.deepEqual(splitForSpeech("前。\n```ts\nconst a = 1;\n```\n後。"), [
    "前。",
    "後。",
  ]);
  assert.deepEqual(splitForSpeech("前。\n```\n閉じていない"), ["前。"]);
});

test("markdown の記号を落とし、リンクは文だけ残す", () => {
  assert.deepEqual(
    splitForSpeech(
      "# 見出し\n- 項目 **太字** と _斜体_ と `code`\n> 引用\n[文](https://example.com)を読め。",
    ),
    ["見出し", "項目 太字 と 斜体 と code", "引用", "文を読め。"],
  );
});

test("番号付きリストの番号は残す", () => {
  assert.deepEqual(splitForSpeech("1. 最初\n2. 次"), ["1. 最初", "2. 次"]);
});
