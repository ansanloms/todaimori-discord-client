import assert from "node:assert/strict";
import { test } from "node:test";
import { todaimori } from "./index.ts";

test("定義は todaimori で、サブコマンドは stop・restart・reset・status・scheduler・task・voice の 7 つだけである", () => {
  assert.equal(todaimori.definition.name, "todaimori");
  assert.deepEqual(
    todaimori.definition.options?.map((option) => option.name),
    ["stop", "restart", "reset", "status", "scheduler", "task", "voice"],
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

test("task run と scheduler trigger の name は autocomplete である", () => {
  type Sub = {
    name: string;
    options: { name: string; autocomplete?: boolean }[];
  };
  const subOf = (group: string, sub: string) =>
    (
      (todaimori.definition.options ?? []).find(
        (option) => option.name === group,
      ) as unknown as { options: Sub[] }
    ).options.find((option) => option.name === sub);
  for (const [group, sub] of [
    ["task", "run"],
    ["scheduler", "trigger"],
  ]) {
    const option = subOf(group, sub)?.options.find((o) => o.name === "name");
    assert.equal(option?.autocomplete, true, `${group} ${sub}`);
  }
});
