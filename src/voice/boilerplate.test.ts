import assert from "node:assert/strict";
import { test } from "node:test";
import { isBoilerplate } from "./boilerplate.ts";

test("定型文は、句点や空白が付いていても一致する", () => {
  assert.equal(isBoilerplate("ご視聴ありがとうございました。"), true);
  assert.equal(isBoilerplate(" ご視聴 ありがとう　ございました！ "), true);
  assert.equal(isBoilerplate("次回もお楽しみに"), true);
});

test("定型文を含む長い文や普通の文は、一致しない", () => {
  assert.equal(
    isBoilerplate("今日の動画はここまでです。ご視聴ありがとうございました。"),
    false,
  );
  assert.equal(isBoilerplate("明日の天気を教えて"), false);
  assert.equal(isBoilerplate("ありがとうございました"), false);
});
