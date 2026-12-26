import { expect, test } from "bun:test";
import { parseInstant } from "./time.ts";

test("Z で終わる ISO 8601 を読む", () => {
  const instant = parseInstant("2030-01-01T00:10:00Z");
  expect(instant?.epochMilliseconds).toBe(1_893_456_600_000);
});

test("オフセット付きの ISO 8601 を読む", () => {
  const instant = parseInstant("2030-01-01T09:10:00+09:00");
  expect(instant?.epochMilliseconds).toBe(1_893_456_600_000);
});

test("日時として読めない文字列は undefined", () => {
  expect(parseInstant("not a date")).toBe(undefined);
  expect(parseInstant("")).toBe(undefined);
});

test("オフセットの無い文字列は undefined", () => {
  expect(parseInstant("2030-01-01T00:10:00")).toBe(undefined);
});
