import { expect, test } from "bun:test";
import { splitMessage } from "./split.ts";

test("splitMessage: 先頭の空行は空白だけの断片として捨て、次の改行で切る", () => {
  expect(splitMessage("\n\nab\ncdef", 6)).toStrictEqual(["ab\n", "cdef"]);
  expect(splitMessage("\nabcdef", 4)).toStrictEqual(["abcd", "ef"]);
});

test("splitMessage: 上限ちょうどの改行入り text は分けない", () => {
  expect(splitMessage("ab\ncd", 5)).toStrictEqual(["ab\ncd"]);
});

test("splitMessage: 上限 1 でも surrogate pair を 1 つずつに分けて終わる", () => {
  // 上限 1 は運用では使わない退化した入力である。このテストの狙いは、切る位置が 0 にならず処理が終わることの保証である。
  // 単独のサロゲートに分かれる出力は現在の挙動であり、望ましい出力として定めたものではない。
  expect(splitMessage("\u{1F600}", 1)).toStrictEqual(["\uD83D", "\uDE00"]);
});

test("splitMessage: 上限ちょうどなら分けない", () => {
  const text = "a".repeat(2000);
  expect(splitMessage(text)).toStrictEqual([text]);
});

test("splitMessage: 上限 + 1 なら分ける", () => {
  const text = "a".repeat(2001);
  const pieces = splitMessage(text);
  expect(pieces.length).toBe(2);
  expect(pieces.join("")).toBe(text);
});

test("splitMessage: 空行を優先して切る", () => {
  const text = "aaaa\nbb\n\ncccc\ndd";
  expect(splitMessage(text, 12)).toStrictEqual(["aaaa\nbb\n\n", "cccc\ndd"]);
});

test("splitMessage: 空行が無ければ改行で切る", () => {
  expect(splitMessage("aaaa\nbbbb\ncccc", 10)).toStrictEqual([
    "aaaa\nbbbb\n",
    "cccc",
  ]);
});

test("splitMessage: 改行の無い長文は上限ちょうどで切る", () => {
  expect(splitMessage("abcdefghij", 4)).toStrictEqual(["abcd", "efgh", "ij"]);
});

test("splitMessage: surrogate pair の間では切らない", () => {
  const pieces = splitMessage("abc\u{1F600}def", 4);
  expect(pieces).toStrictEqual(["abc", "\u{1F600}de", "f"]);
});

test("splitMessage: surrogate pair の両端の code unit でも間では切らない", () => {
  expect(splitMessage("abc\u{10FFFF}def", 4)).toStrictEqual([
    "abc",
    "\u{10FFFF}de",
    "f",
  ]);
  expect(splitMessage("abc\u{10000}def", 4)).toStrictEqual([
    "abc",
    "\u{10000}de",
    "f",
  ]);
  expect(splitMessage("ab\u{1F600}cd", 4)).toStrictEqual(["ab\u{1F600}", "cd"]);
});

test("splitMessage: 空白だけの text は空配列を返す", () => {
  expect(splitMessage("")).toStrictEqual([]);
  expect(splitMessage("  \n\n \t")).toStrictEqual([]);
});

test("splitMessage: 断片の中身は trim しない", () => {
  expect(splitMessage("  a  ", 100)).toStrictEqual(["  a  "]);
});

test("splitMessage: すべての断片が上限以下になる", () => {
  const block = `\`\`\`js\n${"const a = 1;\n".repeat(60)}\`\`\`\n`;
  const text = `${"文章です。".repeat(100)}\n\n${block}${"終わり。\n".repeat(80)}`;
  for (const limit of [50, 100, 333, 2000]) {
    for (const piece of splitMessage(text, limit)) {
      expect(piece.length <= limit, `limit ${limit}: ${piece.length}`).toBe(
        true,
      );
    }
  }
});

test("splitMessage: 全断片を繋ぐと元の本文に一致する", () => {
  const text = "文章です。\n".repeat(50) + "\n" + "終わり。\n".repeat(30);
  for (const limit of [7, 50, 333, 2000]) {
    expect(splitMessage(text, limit).join("")).toBe(text);
  }
});

test("splitMessage: コードブロックの途中で分けても fence の行を足さない", () => {
  const text = `\`\`\`ts\n${"const a = 1;\n".repeat(20)}\`\`\`\n`;
  const pieces = splitMessage(text, 50);
  expect(pieces.length > 1).toBe(true);
  expect(pieces.join("")).toBe(text);
  const count = (value: string) => value.split("```").length - 1;
  expect(count(pieces.join(""))).toBe(count(text));
});
