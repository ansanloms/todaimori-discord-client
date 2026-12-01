import assert from "node:assert/strict";
import { test } from "node:test";
import { todaimori } from "./index.ts";

test("定義は todaimori で、サブコマンドは stop の 1 つだけである", () => {
  assert.equal(todaimori.definition.name, "todaimori");
  assert.deepEqual(
    todaimori.definition.options?.map((option) => option.name),
    ["stop"],
  );
});
