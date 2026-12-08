import assert from "node:assert/strict";
import { test } from "node:test";
import { isBoilerplate } from "./boilerplate.ts";

const LIST = ["ご視聴ありがとうございました", "次回もお楽しみに"];

test("定型文は、句点や空白が付いていても一致する", () => {
  assert.equal(isBoilerplate("ご視聴ありがとうございました。", LIST), true);
  assert.equal(
    isBoilerplate(" ご視聴 ありがとう　ございました！ ", LIST),
    true,
  );
  assert.equal(isBoilerplate("次回もお楽しみに", LIST), true);
});

test("一覧の要素にも同じ正規化を掛ける", () => {
  assert.equal(
    isBoilerplate("次回もお楽しみに", ["次回も お楽しみに。"]),
    true,
  );
});

test("定型文を含む長い文や普通の文は、一致しない", () => {
  assert.equal(
    isBoilerplate(
      "今日の動画はここまでです。ご視聴ありがとうございました。",
      LIST,
    ),
    false,
  );
  assert.equal(isBoilerplate("明日の天気を教えて", LIST), false);
  assert.equal(isBoilerplate("ありがとうございました", LIST), false);
});

test("一覧が空なら、何も一致しない", () => {
  assert.equal(isBoilerplate("ご視聴ありがとうございました", []), false);
});
