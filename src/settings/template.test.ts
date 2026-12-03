import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceTemplateVariables } from "./template.ts";

test("replaceTemplateVariables: キーを値に置き換える", () => {
  assert.equal(
    replaceTemplateVariables("channel は {{discord.channel.id}} である。", {
      "discord.channel.id": "123",
    }),
    "channel は 123 である。",
  );
});

test("replaceTemplateVariables: 変数に無いキーは {{...}} のまま残す", () => {
  assert.equal(
    replaceTemplateVariables("{{discord.user.id}} と {{discord.guild.id}}", {
      "discord.guild.id": "g",
    }),
    "{{discord.user.id}} と g",
  );
});

test("replaceTemplateVariables: [\\w.] 以外を含むキーは置換しない", () => {
  assert.equal(
    replaceTemplateVariables("{{ a }} {{a-b}} {{a b}}", {
      a: "x",
      "a-b": "y",
      "a b": "z",
    }),
    "{{ a }} {{a-b}} {{a b}}",
  );
});

test("replaceTemplateVariables: 継承キーは置換しない", () => {
  assert.equal(
    replaceTemplateVariables("{{constructor}} {{toString}} {{__proto__}}", {}),
    "{{constructor}} {{toString}} {{__proto__}}",
  );
});

test("replaceTemplateVariables: 同じキーが複数あればすべて置き換える", () => {
  assert.equal(
    replaceTemplateVariables("{{a}}-{{a}}-{{b}}", { a: "1", b: "2" }),
    "1-1-2",
  );
});

test("replaceTemplateVariables: 空文字の値でも置き換える", () => {
  assert.equal(replaceTemplateVariables("[{{a}}]", { a: "" }), "[]");
});
