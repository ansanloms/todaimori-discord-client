import assert from "node:assert/strict";
import { test } from "node:test";
import { CUSTOM_ID_ACTIONS, buildCustomId, parseCustomId } from "./customId.ts";

test("組み立てと解釈が往復する", () => {
  for (const action of CUSTOM_ID_ACTIONS) {
    const parts = { kind: "ap", key: "k7f3a9x2", action } as const;
    const id = buildCustomId(parts);
    assert.equal(id, `ap:k7f3a9x2:${action}`);
    assert.deepEqual(parseCustomId(id), parts);
  }
});

test("custom_id は 100 文字に収まる", () => {
  const id = buildCustomId({
    kind: "ap",
    key: "k7f3a9x2",
    action: "reasonModal",
  });
  assert.ok(id.length <= 100);
});

test("形に合わない文字列は undefined", () => {
  for (const bad of [
    "",
    "ap",
    "ap:key",
    "ap:key:allow:0",
    "qs:key:allow",
    "ap::allow",
    "ap:k-y:allow",
    "ap:key:unknown",
    "ap:key:",
  ]) {
    assert.equal(parseCustomId(bad), undefined, bad);
  }
});
