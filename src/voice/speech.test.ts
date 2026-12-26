import { expect, test } from "bun:test";
import { createSentenceBuffer, splitForSpeech } from "./speech.ts";

test("文末の記号と改行で区切り、記号は文に残す", () => {
  expect(
    splitForSpeech("おはよう。元気か？うん!\nそうか?!\n\n以上"),
  ).toStrictEqual(["おはよう。", "元気か？", "うん!", "そうか?!", "以上"]);
});

test("空の文と空白だけの行は捨てる", () => {
  expect(splitForSpeech("  \n\n   ")).toStrictEqual([]);
  expect(splitForSpeech("")).toStrictEqual([]);
});

test("URL を落とす", () => {
  expect(
    splitForSpeech("見ろ https://example.com/a?b=1 これだ。"),
  ).toStrictEqual(["見ろ  これだ。"]);
  expect(splitForSpeech("http://example.com")).toStrictEqual([]);
});

test("コードブロックを落とす", () => {
  expect(splitForSpeech("前。\n```ts\nconst a = 1;\n```\n後。")).toStrictEqual([
    "前。",
    "後。",
  ]);
  expect(splitForSpeech("前。\n```\n閉じていない")).toStrictEqual(["前。"]);
});

test("markdown の記号を落とし、リンクは文だけ残す", () => {
  expect(
    splitForSpeech(
      "# 見出し\n- 項目 **太字** と _斜体_ と `code`\n> 引用\n[文](https://example.com)を読め。",
    ),
  ).toStrictEqual([
    "見出し",
    "項目 太字 と 斜体 と code",
    "引用",
    "文を読め。",
  ]);
});

test("番号付きリストの番号は残す", () => {
  expect(splitForSpeech("1. 最初\n2. 次")).toStrictEqual(["1. 最初", "2. 次"]);
});

test("sentence buffer: 1 回の push で文が完成すれば返す", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("一です。二です。")).toStrictEqual([
    "一です。",
    "二です。",
  ]);
  expect(buffer.flush()).toStrictEqual([]);
});

test("sentence buffer: 複数の断片にまたがって文が完成する", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("こん")).toStrictEqual([]);
  expect(buffer.push("にちは。また")).toStrictEqual(["こんにちは。"]);
  expect(buffer.push("明日")).toStrictEqual([]);
  expect(buffer.push("ね！")).toStrictEqual(["また明日ね！"]);
});

test("sentence buffer: 文末の無い断片は返さず flush で返す", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("途中まで")).toStrictEqual([]);
  expect(buffer.flush()).toStrictEqual(["途中まで"]);
  expect(buffer.flush()).toStrictEqual([]);
});

test("sentence buffer: コードブロックの途中では返さず、閉じたら続きを返す", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("前。\n```\nコード。\n")).toStrictEqual([]);
  expect(buffer.push("```\n続き。")).toStrictEqual(["前。", "続き。"]);
});

test("sentence buffer: URL の中の ? では切らない", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("見て https://example.com/?a=1")).toStrictEqual([]);
  expect(buffer.push("&b=2 ね。")).toStrictEqual(["見て  ね。"]);
});

test("sentence buffer: 改行で切る", () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push("一行目\n二行")).toStrictEqual(["一行目"]);
  expect(buffer.flush()).toStrictEqual(["二行"]);
});
