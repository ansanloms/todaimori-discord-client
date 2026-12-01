import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";

test("frontmatter があれば本文と分ける", () => {
  const result = splitFrontmatter("---\nmodel: a\n---\n\n本文\n");

  assert.deepEqual(result, { frontmatter: "model: a", body: "本文" });
});

test("frontmatter が無ければ全体が本文になる", () => {
  const result = splitFrontmatter("\n本文\n続き\n");

  assert.deepEqual(result, { frontmatter: null, body: "本文\n続き" });
});

test("空の frontmatter は空文字になる", () => {
  const result = splitFrontmatter("---\n---\n本文");

  assert.deepEqual(result, { frontmatter: "", body: "本文" });
});

test("閉じの --- が無ければエラーを投げる", () => {
  assert.throws(() => splitFrontmatter("---\nmodel: a\n本文"), /---/);
});

test("先頭の BOM を取り除く", () => {
  const result = splitFrontmatter("﻿---\nmodel: a\n---\n本文");

  assert.deepEqual(result, { frontmatter: "model: a", body: "本文" });
});

test("CRLF の改行も扱う", () => {
  const result = splitFrontmatter("---\r\nmodel: a\r\n---\r\n本文\r\n続き\r\n");

  assert.deepEqual(result, { frontmatter: "model: a", body: "本文\n続き" });
});

test("区切りの行末の空白は許す", () => {
  const result = splitFrontmatter("---  \nmodel: a\n---\t\n本文");

  assert.deepEqual(result, { frontmatter: "model: a", body: "本文" });
});

test("本文中の --- は区切りとして扱わない", () => {
  const result = splitFrontmatter("---\nmodel: a\n---\n前\n---\n後");

  assert.deepEqual(result, { frontmatter: "model: a", body: "前\n---\n後" });
});

test("frontmatter が無いときの本文中の --- も区切りにしない", () => {
  const result = splitFrontmatter("前\n---\nmodel: a\n---\n後");

  assert.equal(result.frontmatter, null);
});

test("null と中身が空の YAML は空の mapping になる", () => {
  assert.deepEqual(parseFrontmatter(null), {});
  assert.deepEqual(parseFrontmatter(""), {});
  assert.deepEqual(parseFrontmatter("# コメントだけ"), {});
});

test("mapping を解析する", () => {
  assert.deepEqual(parseFrontmatter("model: a\nonce: true"), {
    model: "a",
    once: true,
  });
});

test("mapping でない YAML はエラーを投げる", () => {
  assert.throws(() => parseFrontmatter("- a\n- b"), /mapping/);
  assert.throws(() => parseFrontmatter("text"), /mapping/);
});

test("YAML として不正ならエラーを投げる", () => {
  assert.throws(() => parseFrontmatter("a: [b"), /YAML/);
});

test("重複キーはエラーを投げる", () => {
  assert.throws(() => parseFrontmatter("model: a\nmodel: b"), /unique/);
});

test("CRLF の本文は frontmatter の有無によらず LF になる", () => {
  const without = splitFrontmatter("本文\r\n続き\r\n");
  const withFrontmatter = splitFrontmatter(
    "---\r\nmodel: a\r\n---\r\n本文\r\n続き\r\n",
  );

  assert.deepEqual(without, { frontmatter: null, body: "本文\n続き" });
  assert.equal(withFrontmatter.body, without.body);
});
