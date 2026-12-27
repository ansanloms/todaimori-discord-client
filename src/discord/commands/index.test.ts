import { expect, test } from "bun:test";
import { todaimori } from "./index.ts";

test("定義は todaimori で、サブコマンドは stop・restart・reset・status・scheduler・task・voice の 7 つだけである", () => {
  expect(todaimori.definition.name).toBe("todaimori");
  expect(
    todaimori.definition.options?.map((option) => option.name),
  ).toStrictEqual([
    "stop",
    "restart",
    "reset",
    "status",
    "scheduler",
    "task",
    "voice",
  ]);
});

test("scheduler グループの配下は list と trigger である", () => {
  const group = todaimori.definition.options?.find(
    (option) => option.name === "scheduler",
  ) as { options: { name: string }[] };
  expect(group.options.map((option) => option.name)).toStrictEqual([
    "list",
    "trigger",
  ]);
});

test("task グループの配下は list と run である", () => {
  const group = todaimori.definition.options?.find(
    (option) => option.name === "task",
  ) as { options: { name: string }[] };
  expect(group.options.map((option) => option.name)).toStrictEqual([
    "list",
    "run",
  ]);
});

test("voice グループの配下は join と leave である", () => {
  const group = todaimori.definition.options?.find(
    (option) => option.name === "voice",
  ) as { options: { name: string }[] };
  expect(group.options.map((option) => option.name)).toStrictEqual([
    "join",
    "leave",
  ]);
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
    expect(option?.autocomplete, `${group} ${sub}`).toBe(true);
  }
});
