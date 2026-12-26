import { expect, test } from "bun:test";
import { isBoilerplate } from "./boilerplate.ts";

const LIST = ["ご視聴ありがとうございました", "次回もお楽しみに"];

test("定型文は、句点や空白が付いていても一致する", () => {
  expect(isBoilerplate("ご視聴ありがとうございました。", LIST)).toBe(true);
  expect(isBoilerplate(" ご視聴 ありがとう　ございました！ ", LIST)).toBe(true);
  expect(isBoilerplate("次回もお楽しみに", LIST)).toBe(true);
});

test("一覧の要素にも同じ正規化を掛ける", () => {
  expect(isBoilerplate("次回もお楽しみに", ["次回も お楽しみに。"])).toBe(true);
});

test("定型文を含む長い文や普通の文は、一致しない", () => {
  expect(
    isBoilerplate(
      "今日の動画はここまでです。ご視聴ありがとうございました。",
      LIST,
    ),
  ).toBe(false);
  expect(isBoilerplate("明日の天気を教えて", LIST)).toBe(false);
  expect(isBoilerplate("ありがとうございました", LIST)).toBe(false);
});

test("一覧が空なら、何も一致しない", () => {
  expect(isBoilerplate("ご視聴ありがとうございました", [])).toBe(false);
});
