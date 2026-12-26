import { expect, test } from "bun:test";
import { messageOf } from "./error-message.ts";

test("Error は message を返す", () => {
  expect(messageOf(new Error("失敗"))).toBe("失敗");
});

test("Error 以外は文字列にする", () => {
  expect(messageOf("文字列")).toBe("文字列");
  expect(messageOf(42)).toBe("42");
  expect(messageOf(undefined)).toBe("undefined");
});
