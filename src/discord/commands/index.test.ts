import assert from "node:assert/strict";
import { test } from "node:test";
import { todaimori } from "./index.ts";

test("定義は todaimori で、サブコマンドは stop・restart・reset・status・scheduler・task の 6 つだけである", () => {
  assert.equal(todaimori.definition.name, "todaimori");
  assert.deepEqual(
    todaimori.definition.options?.map((option) => option.name),
    ["stop", "restart", "reset", "status", "scheduler", "task"],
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

test("task グループの配下は list と run である", () => {
  const group = todaimori.definition.options?.find(
    (option) => option.name === "task",
  ) as { options: { name: string }[] };
  assert.deepEqual(
    group.options.map((option) => option.name),
    ["list", "run"],
  );
});
