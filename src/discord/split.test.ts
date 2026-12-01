import assert from "node:assert/strict";
import { test } from "node:test";
import { splitMessage } from "./split.ts";

test("splitMessage: 上限ちょうどなら分けない", () => {
  const text = "a".repeat(2000);
  assert.deepEqual(splitMessage(text), [text]);
});

test("splitMessage: 上限 + 1 なら分ける", () => {
  const text = "a".repeat(2001);
  const pieces = splitMessage(text);
  assert.equal(pieces.length, 2);
  assert.equal(pieces.join(""), text);
});

test("splitMessage: 空行を優先して切る", () => {
  const text = "aaaa\nbb\n\ncccc\ndd";
  assert.deepEqual(splitMessage(text, 12), ["aaaa\nbb\n\n", "cccc\ndd"]);
});

test("splitMessage: 空行が無ければ改行で切る", () => {
  assert.deepEqual(splitMessage("aaaa\nbbbb\ncccc", 10), [
    "aaaa\nbbbb\n",
    "cccc",
  ]);
});

test("splitMessage: 改行の無い長文は上限ちょうどで切る", () => {
  assert.deepEqual(splitMessage("abcdefghij", 4), ["abcd", "efgh", "ij"]);
});

test("splitMessage: surrogate pair の間では切らない", () => {
  const pieces = splitMessage("abc\u{1F600}def", 4);
  assert.deepEqual(pieces, ["abc", "\u{1F600}de", "f"]);
});

test("splitMessage: コードブロックの途中で切れたら閉じて開き直す (言語名つき)", () => {
  const text = "```ts\nline1\nline2\nline3\n```";
  const pieces = splitMessage(text, 22);
  assert.deepEqual(pieces, ["```ts\nline1\nline2\n```", "```ts\nline3\n```"]);
  for (const piece of pieces) {
    assert.ok(piece.length <= 22);
  }
});

test("splitMessage: コードブロックの途中で切れたら閉じて開き直す (言語名なし)", () => {
  const text = "```\nline1\nline2\nline3\n```";
  const pieces = splitMessage(text, 16);
  assert.deepEqual(pieces, [
    "```\nline1\n```",
    "```\nline2\n```",
    "```\nline3\n```",
  ]);
});

test("splitMessage: 空白だけの text は空配列を返す", () => {
  assert.deepEqual(splitMessage(""), []);
  assert.deepEqual(splitMessage("  \n\n \t"), []);
});

test("splitMessage: 断片の中身は trim しない", () => {
  assert.deepEqual(splitMessage("  a  ", 100), ["  a  "]);
});

test("splitMessage: 開き直しの行だけで上限を使い切る入力でも前へ進む", () => {
  const text = `\`\`\`${"x".repeat(30)}\n${"y".repeat(100)}`;
  const pieces = splitMessage(text, 20);
  assert.ok(pieces.length > 0);
  for (const piece of pieces) {
    assert.ok(piece.length <= 22, `${piece.length}`);
  }
});

test("splitMessage: すべての断片が上限以下になる", () => {
  const block = `\`\`\`js\n${"const a = 1;\n".repeat(60)}\`\`\`\n`;
  const text = `${"文章です。".repeat(100)}\n\n${block}${"終わり。\n".repeat(80)}`;
  for (const limit of [50, 100, 333, 2000]) {
    for (const piece of splitMessage(text, limit)) {
      assert.ok(piece.length <= limit, `limit ${limit}: ${piece.length}`);
    }
  }
});

test("splitMessage: 開きの行の直後で切らず、中身が空のコードブロックの断片を出さない", () => {
  const text = "intro text\n```py\nprint(1)\nprint(2)\n```";
  const limit = 14;
  const pieces = splitMessage(text, limit);
  const bodies: string[] = [];
  for (const piece of pieces) {
    assert.ok(piece.length <= limit, `${piece.length}`);
    const content = piece
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("```"))
      .join("\n");
    assert.notEqual(content.trim(), "", piece);
    bodies.push(content);
  }
  const strip = (value: string) => value.replace(/\s+/g, "");
  const original = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("```"))
    .join("\n");
  assert.equal(strip(bodies.join("")), strip(original));
});

test("splitMessage: 3 連のバッククォートで始まる 1 行だけの応答は失われない", () => {
  assert.deepEqual(splitMessage("```ls -la```"), ["```ls -la```"]);
});

test("splitMessage: 空のコードブロックだけの応答はそのまま返す", () => {
  assert.deepEqual(splitMessage("```\n```"), ["```\n```"]);
});

test("splitMessage: 行頭が 3 連のバッククォートの行だけの本文でも中身が失われない", () => {
  const lines = ["```a```", "```b```", "```c```"];
  const pieces = splitMessage(lines.join("\n"), 12);
  const joined = pieces.join("\n");
  for (const line of lines) {
    assert.ok(joined.includes(line), `${line}: ${JSON.stringify(pieces)}`);
  }
  for (const piece of pieces) {
    assert.ok(piece.length <= 12, `${piece.length}`);
  }
});

test("splitMessage: 開きの行と閉じの行だけの断片を出さない", () => {
  const pieces = splitMessage("intro text\n```py\nprint(1)\nprint(2)\n```", 14);
  assert.ok(pieces.length > 0);
  for (const piece of pieces) {
    assert.notEqual(piece.trim(), "```py\n```");
    assert.notEqual(piece.trim(), "```py```");
  }
});
