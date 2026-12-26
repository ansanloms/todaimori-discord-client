import { expect, test } from "bun:test";
import { parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";

test("frontmatter があれば本文と分ける", () => {
  const result = splitFrontmatter("---\nmodel: a\n---\n\n本文\n");

  expect(result).toStrictEqual({ frontmatter: "model: a", body: "本文" });
});

test("frontmatter が無ければ全体が本文になる", () => {
  const result = splitFrontmatter("\n本文\n続き\n");

  expect(result).toStrictEqual({ frontmatter: null, body: "本文\n続き" });
});

test("空の frontmatter は空文字になる", () => {
  const result = splitFrontmatter("---\n---\n本文");

  expect(result).toStrictEqual({ frontmatter: "", body: "本文" });
});

test("閉じの --- が無ければエラーを投げる", () => {
  expect(() => splitFrontmatter("---\nmodel: a\n本文")).toThrow(/---/);
});

test("先頭の BOM を取り除く", () => {
  const result = splitFrontmatter("﻿---\nmodel: a\n---\n本文");

  expect(result).toStrictEqual({ frontmatter: "model: a", body: "本文" });
});

test("CRLF の改行も扱う", () => {
  const result = splitFrontmatter("---\r\nmodel: a\r\n---\r\n本文\r\n続き\r\n");

  expect(result).toStrictEqual({ frontmatter: "model: a", body: "本文\n続き" });
});

test("区切りの行末の空白は許す", () => {
  const result = splitFrontmatter("---  \nmodel: a\n---\t\n本文");

  expect(result).toStrictEqual({ frontmatter: "model: a", body: "本文" });
});

test("本文中の --- は区切りとして扱わない", () => {
  const result = splitFrontmatter("---\nmodel: a\n---\n前\n---\n後");

  expect(result).toStrictEqual({
    frontmatter: "model: a",
    body: "前\n---\n後",
  });
});

test("frontmatter が無いときの本文中の --- も区切りにしない", () => {
  const result = splitFrontmatter("前\n---\nmodel: a\n---\n後");

  expect(result.frontmatter).toBe(null);
});

test("null と中身が空の YAML は空の mapping になる", () => {
  expect(parseFrontmatter(null)).toStrictEqual({});
  expect(parseFrontmatter("")).toStrictEqual({});
  expect(parseFrontmatter("# コメントだけ")).toStrictEqual({});
});

test("mapping を解析する", () => {
  expect(parseFrontmatter("model: a\nonce: true")).toStrictEqual({
    model: "a",
    once: true,
  });
});

test("mapping でない YAML はエラーを投げる", () => {
  expect(() => parseFrontmatter("- a\n- b")).toThrow(/mapping/);
  expect(() => parseFrontmatter("text")).toThrow(/mapping/);
});

test("YAML として不正ならエラーを投げる", () => {
  expect(() => parseFrontmatter("a: [b")).toThrow(/YAML/);
});

test("重複キーはエラーを投げる", () => {
  expect(() => parseFrontmatter("model: a\nmodel: b")).toThrow(/unique/);
});

test("CRLF の本文は frontmatter の有無によらず LF になる", () => {
  const without = splitFrontmatter("本文\r\n続き\r\n");
  const withFrontmatter = splitFrontmatter(
    "---\r\nmodel: a\r\n---\r\n本文\r\n続き\r\n",
  );

  expect(without).toStrictEqual({ frontmatter: null, body: "本文\n続き" });
  expect(withFrontmatter.body).toBe(without.body);
});
