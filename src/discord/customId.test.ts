import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CUSTOM_ID_ACTIONS,
  QUESTION_ACTIONS,
  buildCustomId,
  parseCustomId,
} from "./customId.ts";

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
    "ap::allow",
    "ap:k-y:allow",
    "ap:key:unknown",
    "ap:key:",
  ]) {
    assert.equal(parseCustomId(bad), undefined, bad);
  }
});

test("質問の操作が往復する", () => {
  for (const action of QUESTION_ACTIONS) {
    const parts = { kind: "qs", key: "k7f3a9x2", action } as const;
    const id = buildCustomId(parts);
    assert.equal(id, `qs:k7f3a9x2:${action}`);
    assert.deepEqual(parseCustomId(id), parts);
  }
});

test("select は添字を持ち、往復する", () => {
  for (const index of [0, 1, 2, 3]) {
    const parts = { kind: "qs", key: "k1", action: "sel", index } as const;
    const id = buildCustomId(parts);
    assert.equal(id, `qs:k1:sel:${index}`);
    assert.deepEqual(parseCustomId(id), parts);
  }
});

test("質問の custom_id の形に合わないものは undefined", () => {
  for (const bad of [
    "qs:k1:sel",
    "qs:k1:sel:4",
    "qs:k1:sel:-1",
    "qs:k1:sel:01",
    "qs:k1:sel:x",
    "qs:k1:send:0",
    "qs:k1:allow",
    "ap:k1:allow:0",
    "ap:k1:sel:0",
    "xx:k1:send",
  ]) {
    assert.equal(parseCustomId(bad), undefined, bad);
  }
});

test("質問の custom_id は 100 文字に収まる", () => {
  const id = buildCustomId({
    kind: "qs",
    key: "k7f3a9x2",
    action: "declineModal",
  });
  assert.ok(id.length <= 100);
});
