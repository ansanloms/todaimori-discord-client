import assert from "node:assert/strict";
import { test } from "node:test";
import { createSentenceBuffer, splitForSpeech } from "./speech.ts";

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

test("sentence buffer: 1 回の push で文が完成すれば返す", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("一です。二です。"), ["一です。", "二です。"]);
  assert.deepEqual(buffer.flush(), []);
});

test("sentence buffer: 複数の断片にまたがって文が完成する", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("こん"), []);
  assert.deepEqual(buffer.push("にちは。また"), ["こんにちは。"]);
  assert.deepEqual(buffer.push("明日"), []);
  assert.deepEqual(buffer.push("ね！"), ["また明日ね！"]);
});

test("sentence buffer: 文末の無い断片は返さず flush で返す", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("途中まで"), []);
  assert.deepEqual(buffer.flush(), ["途中まで"]);
  assert.deepEqual(buffer.flush(), []);
});

test("sentence buffer: コードブロックの途中では返さず、閉じたら続きを返す", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("前。\n```\nコード。\n"), []);
  assert.deepEqual(buffer.push("```\n続き。"), ["前。", "続き。"]);
});

test("sentence buffer: URL の中の ? では切らない", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("見て https://example.com/?a=1"), []);
  assert.deepEqual(buffer.push("&b=2 ね。"), ["見て  ね。"]);
});

test("sentence buffer: 改行で切る", () => {
  const buffer = createSentenceBuffer();
  assert.deepEqual(buffer.push("一行目\n二行"), ["一行目"]);
  assert.deepEqual(buffer.flush(), ["二行"]);
});
