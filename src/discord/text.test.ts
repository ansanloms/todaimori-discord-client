import { expect, test } from "bun:test";
import {
  deadlineLine,
  escapeCodeFence,
  inline,
  safeBoundary,
  truncate,
} from "./text.ts";

test("truncate: 上限ちょうどは切らない", () => {
  expect(truncate("abc", 3)).toBe("abc");
  expect(truncate("abcd", 3)).toBe("abc");
  expect(truncate("abc", 0)).toBe("");
});

test("truncate: surrogate pair の間なら 1 つ手前で切る", () => {
  const text = "a😀b";
  expect(truncate(text, 2)).toBe("a");
  expect(truncate(text, 3)).toBe("a😀");
  expect(truncate("😀", 1)).toBe("");
});

test("truncate: surrogate pair の両端の code unit でも間では切らない", () => {
  expect(truncate("\u{10000}", 1)).toBe("");
  expect(truncate("\u{10FFFF}", 1)).toBe("");
});

test("truncate: 単独の下位 surrogate の手前では切る位置を動かさない", () => {
  expect(truncate("ab\uDC00c", 2)).toBe("ab");
});

test("safeBoundary: pair の間なら 1 つ手前、それ以外は index のまま", () => {
  const text = "a😀b";
  expect(safeBoundary(text, 2)).toBe(1);
  expect(safeBoundary(text, 1)).toBe(1);
  expect(safeBoundary(text, 3)).toBe(3);
  expect(safeBoundary(text, 0)).toBe(0);
  // 直後が下位でない孤立した上位は動かさない。
  expect(safeBoundary("a\ud83dbc", 2)).toBe(2);
});

test("escapeCodeFence: 連続する ` の 2 つ目と 3 つ目の間に挟む", () => {
  expect(escapeCodeFence("```json")).toBe("``​`json");
  expect(escapeCodeFence("``")).toBe("``");
  expect(escapeCodeFence("`")).toBe("`");
  expect(escapeCodeFence("a`b")).toBe("a`b");
});

test("escapeCodeFence: 長い連続でも ` が 3 つ並ばない", () => {
  for (let n = 3; n <= 12; n++) {
    expect(!escapeCodeFence("`".repeat(n)).includes("```"), String(n)).toBe(
      true,
    );
  }
});

test("inline: ` と改行を置き換えてインラインコードにする", () => {
  expect(inline("a`b\nc")).toBe("`a'b c`");
});

test("deadlineLine: 読める期限は相対と絶対の時刻を出し、読めなければ undefined", () => {
  const seconds =
    Temporal.Instant.from("2030-01-01T00:10:00Z").epochMilliseconds / 1000;
  expect(deadlineLine("2030-01-01T00:10:00Z")).toBe(
    `期限: <t:${seconds}:R> (<t:${seconds}:f>)`,
  );
  expect(deadlineLine("not a date")).toBe(undefined);
});
