import assert from "node:assert/strict";
import { test } from "node:test";
import { todaimori } from "./index.ts";

test("定義は todaimori で、サブコマンドは stop・restart・reset・status・scheduler の 5 つだけである", () => {
  assert.equal(todaimori.definition.name, "todaimori");
  assert.deepEqual(
    todaimori.definition.options?.map((option) => option.name),
    ["stop", "restart", "reset", "status", "scheduler"],
  );
});

test("scheduler グループの配下は list と trigger である", () => {
  const group = todaimori.definition.options?.find(
    (option) => option.name === "scheduler",
  ) as { options: { name: string }[] };
  assert.deepEqual(
    group.options.map((option) => option.name),
    ["list", "trigger"],
  );
});
