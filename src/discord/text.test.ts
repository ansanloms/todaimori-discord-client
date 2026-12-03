import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deadlineLine,
  escapeCodeFence,
  inline,
  safeBoundary,
  truncate,
} from "./text.ts";

test("truncate: 上限ちょうどは切らない", () => {
  assert.equal(truncate("abc", 3), "abc");
  assert.equal(truncate("abcd", 3), "abc");
  assert.equal(truncate("abc", 0), "");
});

test("truncate: surrogate pair の間なら 1 つ手前で切る", () => {
  const text = "a😀b";
  assert.equal(truncate(text, 2), "a");
  assert.equal(truncate(text, 3), "a😀");
  assert.equal(truncate("😀", 1), "");
});

test("truncate: surrogate pair の両端の code unit でも間では切らない", () => {
  assert.equal(truncate("\u{10000}", 1), "");
  assert.equal(truncate("\u{10FFFF}", 1), "");
});

test("truncate: 単独の下位 surrogate の手前では切る位置を動かさない", () => {
  assert.equal(truncate("ab\uDC00c", 2), "ab");
});

test("safeBoundary: pair の間なら 1 つ手前、それ以外は index のまま", () => {
  const text = "a😀b";
  assert.equal(safeBoundary(text, 2), 1);
  assert.equal(safeBoundary(text, 1), 1);
  assert.equal(safeBoundary(text, 3), 3);
  assert.equal(safeBoundary(text, 0), 0);
  // 直後が下位でない孤立した上位は動かさない。
  assert.equal(safeBoundary("a\ud83dbc", 2), 2);
});

test("escapeCodeFence: 連続する ` の 2 つ目と 3 つ目の間に挟む", () => {
  assert.equal(escapeCodeFence("```json"), "``​`json");
  assert.equal(escapeCodeFence("``"), "``");
  assert.equal(escapeCodeFence("`"), "`");
  assert.equal(escapeCodeFence("a`b"), "a`b");
});

test("escapeCodeFence: 長い連続でも ` が 3 つ並ばない", () => {
  for (let n = 3; n <= 12; n++) {
    assert.ok(!escapeCodeFence("`".repeat(n)).includes("```"), String(n));
  }
});

test("inline: ` と改行を置き換えてインラインコードにする", () => {
  assert.equal(inline("a`b\nc"), "`a'b c`");
});

test("deadlineLine: 読める期限は相対と絶対の時刻を出し、読めなければ undefined", () => {
  const seconds =
    Temporal.Instant.from("2030-01-01T00:10:00Z").epochMilliseconds / 1000;
  assert.equal(
    deadlineLine("2030-01-01T00:10:00Z"),
    `期限: <t:${seconds}:R> (<t:${seconds}:f>)`,
  );
  assert.equal(deadlineLine("not a date"), undefined);
});
