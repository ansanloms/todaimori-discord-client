import assert from "node:assert/strict";
import { test } from "node:test";
import { splitMessage, splitOutput } from "./split.ts";

test("splitMessage: 先頭の空行は空白だけの断片として捨て、次の改行で切る", () => {
  assert.deepEqual(splitMessage("\n\nab\ncdef", 6), ["ab\n", "cdef"]);
  assert.deepEqual(splitMessage("\nabcdef", 4), ["abcd", "ef"]);
});

test("splitMessage: 上限ちょうどの改行入り text は分けない", () => {
  assert.deepEqual(splitMessage("ab\ncd", 5), ["ab\ncd"]);
});

test("splitMessage: 上限 1 でも surrogate pair を 1 つずつに分けて終わる", () => {
  // 上限 1 は運用では使わない退化した入力である。このテストの狙いは、切る位置が 0 にならず処理が終わることの保証である。
  // 単独のサロゲートに分かれる出力は現在の挙動であり、望ましい出力として定めたものではない。
  assert.deepEqual(splitMessage("\u{1F600}", 1), ["\uD83D", "\uDE00"]);
});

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

test("splitMessage: surrogate pair の両端の code unit でも間では切らない", () => {
  assert.deepEqual(splitMessage("abc\u{10FFFF}def", 4), [
    "abc",
    "\u{10FFFF}de",
    "f",
  ]);
  assert.deepEqual(splitMessage("abc\u{10000}def", 4), [
    "abc",
    "\u{10000}de",
    "f",
  ]);
  assert.deepEqual(splitMessage("ab\u{1F600}cd", 4), ["ab\u{1F600}", "cd"]);
});

test("splitMessage: 空白だけの text は空配列を返す", () => {
  assert.deepEqual(splitMessage(""), []);
  assert.deepEqual(splitMessage("  \n\n \t"), []);
});

test("splitMessage: 断片の中身は trim しない", () => {
  assert.deepEqual(splitMessage("  a  ", 100), ["  a  "]);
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

test("splitMessage: 全断片を繋ぐと元の本文に一致する", () => {
  const text = "文章です。\n".repeat(50) + "\n" + "終わり。\n".repeat(30);
  for (const limit of [7, 50, 333, 2000]) {
    assert.equal(splitMessage(text, limit).join(""), text);
  }
});

test("splitMessage: コードブロックの途中で分けても fence の行を足さない", () => {
  const text = `\`\`\`ts\n${"const a = 1;\n".repeat(20)}\`\`\`\n`;
  const pieces = splitMessage(text, 50);
  assert.ok(pieces.length > 1);
  assert.equal(pieces.join(""), text);
  const count = (value: string) => value.split("```").length - 1;
  assert.equal(count(pieces.join("")), count(text));
});

test("splitOutput: 5 件以下で truncated でなければそのまま返す", () => {
  assert.deepEqual(
    splitOutput("aaaa\nbbbb\ncccc", { truncated: false, limit: 10 }),
    ["aaaa\nbbbb\n", "cccc"],
  );
});

test("splitOutput: 5 件を超えたら先頭の 5 件だけを残し、最後に省略の文を付ける", () => {
  const pieces = splitOutput("a".repeat(2000 * 6), { truncated: false });
  assert.equal(pieces.length, 5);
  assert.ok(pieces[4]?.endsWith("(出力が長いため以降を省略した。)"));
  assert.ok(pieces.every((piece) => piece.length <= 2000));
  assert.equal(pieces[0], "a".repeat(2000));
});

test("splitOutput: truncated なら件数が少なくても最後に省略の文を付ける", () => {
  const pieces = splitOutput("abc", { truncated: true });
  assert.deepEqual(pieces, ["abc\n(出力が長いため以降を省略した。)"]);
});

test("splitOutput: 上限ちょうどの最後の投稿に省略の文を付けても 2000 文字を超えない", () => {
  const pieces = splitOutput("a".repeat(2000), { truncated: true });
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0]?.length, 2000);
  assert.ok(pieces[0]?.endsWith("(出力が長いため以降を省略した。)"));
});

test("splitOutput: 5 件ちょうどで truncated でなければ省略の文を付けない", () => {
  const pieces = splitOutput("a".repeat(2000 * 5), { truncated: false });
  assert.equal(pieces.length, 5);
  assert.equal(pieces[4], "a".repeat(2000));
});
