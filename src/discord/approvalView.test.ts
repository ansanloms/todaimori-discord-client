import { expect, test } from "bun:test";
import type { Approval } from "../server/state.ts";
import {
  approvalComponents,
  approvalContent,
  approvalResultContent,
  reasonModal,
} from "./approvalView.ts";
import { staleContent } from "./text.ts";

function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "a1",
    conversation: { id: "discord:100", config: {} as never },
    toolName: "Bash",
    input: { command: "ls" },
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
    ...overrides,
  };
}

test("approvalContent: 見出し・期限・input の順に並ぶ", () => {
  const content = approvalContent(approval());
  const seconds =
    Temporal.Instant.from("2030-01-01T00:10:00Z").epochMilliseconds / 1000;
  const lines = content.split("\n");
  expect(lines[0]).toBe("承認を求めている: `Bash`");
  expect(lines[1]).toBe(`期限: <t:${seconds}:R> (<t:${seconds}:f>)`);
  expect(content.includes('```json\n{\n  "command": "ls"\n}\n```')).toBe(true);
});

test("approvalContent: 期限が読めなければ期限の行を出さない", () => {
  const content = approvalContent(approval({ expiresAt: "not a date" }));
  expect(!content.includes("期限")).toBe(true);
});

test("approvalContent: description と rules を出し、規則を覚える旨を添える", () => {
  const content = approvalContent(
    approval({ description: "説明", rules: ["Bash(ls)", "Bash(cat:*)"] }),
  );
  expect(content.includes("\n説明\n")).toBe(true);
  expect(
    content.includes(
      "規則は server 全体に効き、取り消せない。\n`Bash(ls)`\n`Bash(cat:*)`\n",
    ),
  ).toBe(true);
});

test("approvalContent: toolName は 100 文字で切り、` を置き換える", () => {
  const content = approvalContent(
    approval({ toolName: "a`" + "b".repeat(200) }),
  );
  const head = content.split("\n")[0] ?? "";
  expect(head).toBe(`承認を求めている: \`a'${"b".repeat(98)}\``);
});

test("approvalContent: description は 500 文字で切る", () => {
  const content = approvalContent(approval({ description: "d".repeat(900) }));
  expect(content.includes("d".repeat(500))).toBe(true);
  expect(!content.includes("d".repeat(501))).toBe(true);
});

test("approvalContent: rules は 300 文字に収め、省いたら注記する", () => {
  const rules = Array.from({ length: 30 }, (_, i) => `Bash(command-${i}:*)`);
  const content = approvalContent(approval({ rules }));
  const block = content.slice(
    content.indexOf("\n`Bash"),
    content.indexOf("\n(規則の一部を省略)"),
  );
  expect(block.length <= 301).toBe(true);
  expect(content.includes("(規則の一部を省略)")).toBe(true);
  // インラインコードが途中で閉じない。
  expect(block.split("`").length % 2).toBe(1);
  expect(content.length <= 2000).toBe(true);
});

test("approvalContent: 規則の残り幅が 1 文字なら載せ、足りなければ注記する", () => {
  const notice = "(規則の一部を省略)";
  const cases: { rules: string[]; shown: string[]; omitted: string[] }[] = [
    { rules: ["r".repeat(293), "x", "y"], shown: ["`x`"], omitted: ["`y`"] },
    { rules: ["r".repeat(293), "xy"], shown: ["`x`"], omitted: ["`xy`"] },
    { rules: ["r".repeat(400)], shown: [], omitted: ["`x`"] },
  ];
  for (const { rules, shown, omitted } of cases) {
    const content = approvalContent(approval({ rules }));
    for (const value of shown) {
      expect(content.includes(value), value).toBe(true);
    }
    for (const value of omitted) {
      expect(!content.includes(value), value).toBe(true);
    }
    expect(
      content.includes(notice),
      JSON.stringify(rules.map((r) => r.length)),
    ).toBe(true);
  }
  const fit = approvalContent(approval({ rules: ["r".repeat(293), "x"] }));
  expect(fit.includes("`x`")).toBe(true);
  expect(!fit.includes(notice)).toBe(true);
});

test("approvalContent: rules が空配列なら規則の節を出さない", () => {
  expect(!approvalContent(approval({ rules: [] })).includes("常に許可")).toBe(
    true,
  );
});

test("approvalContent: 上限ちょうどまでは切らず、超えたら注記を付けて 2000 以下にする", () => {
  const empty = approvalContent(approval({ input: { v: "" } }));
  const room = 2000 - empty.length;
  const exact = approvalContent(approval({ input: { v: "x".repeat(room) } }));
  expect(exact.length).toBe(2000);
  expect(!exact.includes("省略")).toBe(true);

  const over = approvalContent(
    approval({ input: { v: "x".repeat(room + 1) } }),
  );
  expect(over.length <= 2000).toBe(true);
  expect(over).toMatch(/\n\(残り \d+ 文字を省略\)$/);
  expect(over.includes("\n```\n(残り")).toBe(true);
});

test("approvalContent: 長い input は切り詰め、残りの文字数が合う", () => {
  const input = { v: "y".repeat(10_000) };
  const total = JSON.stringify(input, null, 2).length;
  const content = approvalContent(approval({ input }));
  expect(content.length <= 2000).toBe(true);
  const match = /\(残り (\d+) 文字を省略\)$/.exec(content);
  expect(match).toBeTruthy();
  if (!match) {
    expect.unreachable();
  }
  const shown = /```json\n([\s\S]*)\n```\n/.exec(content)?.[1] ?? "";
  expect(shown.length + Number(match[1])).toBe(total);
});

test("approvalContent: input の ``` でコードブロックが壊れない", () => {
  const content = approvalContent(approval({ input: { v: "```\nboom\n```" } }));
  const fences = content.match(/```/g) ?? [];
  expect(fences.length).toBe(2);
});

test("approvalContent: description の ``` や切り詰めでコードブロックが壊れない", () => {
  for (const description of [
    "前\n```js\nconst a = 1;",
    `${"a".repeat(497)}\`\`\`js`,
    "`".repeat(600),
  ]) {
    const content = approvalContent(approval({ description }));
    const jsonAt = content.indexOf("```json");
    expect(jsonAt >= 0).toBe(true);
    // input の囲い以外に ``` が無い。
    expect(!content.slice(0, jsonAt).includes("```"), description).toBe(true);
    expect(content.split("```json").length - 1).toBe(1);
    expect(content.split("```").length - 1).toBe(2);
    expect(content.length <= 2000).toBe(true);
  }
});

test("approvalContent: surrogate pair を割らない", () => {
  const content = approvalContent(
    approval({ input: { v: "😀".repeat(3000) } }),
  );
  expect(content.length <= 2000).toBe(true);
  // 孤立した surrogate が無い。
  expect(
    !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
      content,
    ),
  ).toBe(true);
});

test("approvalComponents: rules の有無でボタンを出し分ける", () => {
  const labels = (a: Approval) =>
    approvalComponents("k1", a)
      .flatMap((row) => row.toJSON().components)
      .map((c) => (c as { label: string }).label);
  expect(labels(approval())).toStrictEqual([
    "許可",
    "拒否",
    "理由を付けて拒否",
  ]);
  expect(labels(approval({ rules: ["r"] }))).toStrictEqual([
    "許可",
    "常に許可",
    "拒否",
    "理由を付けて拒否",
  ]);
  expect(labels(approval({ rules: [] }))).toStrictEqual([
    "許可",
    "拒否",
    "理由を付けて拒否",
  ]);
});

test("approvalComponents: custom_id に鍵と操作が入る", () => {
  const rows = approvalComponents("k1", approval({ rules: ["r"] }));
  expect(rows.length).toBe(1);
  const ids = rows[0]
    ?.toJSON()
    .components.map((c) => (c as { custom_id: string }).custom_id);
  expect(ids).toStrictEqual([
    "ap:k1:allow",
    "ap:k1:always",
    "ap:k1:deny",
    "ap:k1:reason",
  ]);
});

test("reasonModal: 必須の Paragraph の text input を Label の中に置く", () => {
  const json = reasonModal("k1").toJSON();
  expect(json.custom_id).toBe("ap:k1:reasonModal");
  expect(json.title.length <= 45).toBe(true);
  expect(json.components.length).toBe(1);
  const label = json.components[0] as {
    component: { custom_id: string; required?: boolean; style: number };
  };
  expect(label.component.custom_id).toBe("comment");
  expect(label.component.required).toBe(true);
  expect(label.component.style).toBe(2);
});

test("approvalResultContent: outcome ごとの表示", () => {
  const a = approval();
  const head = "承認を求めていた: `Bash`";
  expect(approvalResultContent(a, { kind: "resolved" })).toBe(
    `${head}\n許可された。`,
  );
  expect(
    approvalResultContent(a, { kind: "rejected", reason: "declined" }),
  ).toBe(`${head}\n拒否された。`);
  expect(
    approvalResultContent(a, {
      kind: "rejected",
      reason: "declined",
      comment: "だめ",
    }),
  ).toBe(`${head}\n拒否された。\n理由: だめ`);
  expect(
    approvalResultContent(a, {
      kind: "rejected",
      reason: "declined",
      comment: "  ",
    }),
  ).toBe(`${head}\n拒否された。`);
  expect(
    approvalResultContent(a, { kind: "rejected", reason: "expired" }),
  ).toBe(`${head}\n期限が切れた。`);
  expect(
    approvalResultContent(a, { kind: "rejected", reason: "cancelled" }),
  ).toBe(`${head}\n打ち切られた。`);
  expect(approvalResultContent(a, { kind: "invalid" })).toBe(
    `${head}\nこの投稿は無効になった。`,
  );
  expect(approvalResultContent(a, { kind: "stopped" })).toBe(
    `${head}\nclient を止めた。待ちが残っていれば、起動し直したときに新しい投稿が出る。`,
  );
  expect(approvalResultContent(a, { kind: "lost" })).toBe(
    `${head}\n期限を過ぎた。結果は受け取れなかった。`,
  );
});

test("approvalResultContent: 長い理由は 2000 以下に切る", () => {
  const content = approvalResultContent(approval(), {
    kind: "rejected",
    reason: "declined",
    comment: "c".repeat(5000),
  });
  expect(content.length).toBe(2000);
});

test("staleContent: 元の本文に無効の注記を足し、2000 以下に収める", () => {
  expect(staleContent("本文")).toBe("本文\n\nこの投稿は無効になった。");
  expect(staleContent("x".repeat(2000)).length).toBe(2000);
  expect(
    staleContent("x".repeat(2000)).endsWith("この投稿は無効になった。"),
  ).toBe(true);
});
