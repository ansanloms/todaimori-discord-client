import { expect, test } from "bun:test";
import { replaceTemplateVariables } from "./template.ts";

test("replaceTemplateVariables: キーを値に置き換える", () => {
  expect(
    replaceTemplateVariables("channel は {{discord.channel.id}} である。", {
      "discord.channel.id": "123",
    }),
  ).toBe("channel は 123 である。");
});

test("replaceTemplateVariables: 変数に無いキーは {{...}} のまま残す", () => {
  expect(
    replaceTemplateVariables("{{discord.user.id}} と {{discord.guild.id}}", {
      "discord.guild.id": "g",
    }),
  ).toBe("{{discord.user.id}} と g");
});

test("replaceTemplateVariables: [\\w.] 以外を含むキーは置換しない", () => {
  expect(
    replaceTemplateVariables("{{ a }} {{a-b}} {{a b}}", {
      a: "x",
      "a-b": "y",
      "a b": "z",
    }),
  ).toBe("{{ a }} {{a-b}} {{a b}}");
});

test("replaceTemplateVariables: 継承キーは置換しない", () => {
  expect(
    replaceTemplateVariables("{{constructor}} {{toString}} {{__proto__}}", {}),
  ).toBe("{{constructor}} {{toString}} {{__proto__}}");
});

test("replaceTemplateVariables: 同じキーが複数あればすべて置き換える", () => {
  expect(
    replaceTemplateVariables("{{a}}-{{a}}-{{b}}", { a: "1", b: "2" }),
  ).toBe("1-1-2");
});

test("replaceTemplateVariables: 空文字の値でも置き換える", () => {
  expect(replaceTemplateVariables("[{{a}}]", { a: "" })).toBe("[]");
});
