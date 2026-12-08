import assert from "node:assert/strict";
import { test } from "node:test";
import { messageOf } from "./error-message.ts";

test("Error は message を返す", () => {
  assert.equal(messageOf(new Error("失敗")), "失敗");
});

test("Error 以外は文字列にする", () => {
  assert.equal(messageOf("文字列"), "文字列");
  assert.equal(messageOf(42), "42");
  assert.equal(messageOf(undefined), "undefined");
});
