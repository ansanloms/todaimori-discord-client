import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInstant } from "./time.ts";

test("Z で終わる ISO 8601 を読む", () => {
  const instant = parseInstant("2030-01-01T00:10:00Z");
  assert.equal(instant?.epochMilliseconds, 1_893_456_600_000);
});

test("オフセット付きの ISO 8601 を読む", () => {
  const instant = parseInstant("2030-01-01T09:10:00+09:00");
  assert.equal(instant?.epochMilliseconds, 1_893_456_600_000);
});

test("日時として読めない文字列は undefined", () => {
  assert.equal(parseInstant("not a date"), undefined);
  assert.equal(parseInstant(""), undefined);
});

test("オフセットの無い文字列は undefined", () => {
  assert.equal(parseInstant("2030-01-01T00:10:00"), undefined);
});
