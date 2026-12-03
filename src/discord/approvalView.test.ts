import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.equal(lines[0], "承認を求めている: `Bash`");
  assert.equal(lines[1], `期限: <t:${seconds}:R> (<t:${seconds}:f>)`);
  assert.ok(content.includes('```json\n{\n  "command": "ls"\n}\n```'));
});

test("approvalContent: 期限が読めなければ期限の行を出さない", () => {
  const content = approvalContent(approval({ expiresAt: "not a date" }));
  assert.ok(!content.includes("期限"));
});

test("approvalContent: description と rules を出し、規則を覚える旨を添える", () => {
  const content = approvalContent(
    approval({ description: "説明", rules: ["Bash(ls)", "Bash(cat:*)"] }),
  );
  assert.ok(content.includes("\n説明\n"));
  assert.ok(
    content.includes(
      "規則は server 全体に効き、取り消せない。\n`Bash(ls)`\n`Bash(cat:*)`\n",
    ),
  );
});

test("approvalContent: toolName は 100 文字で切り、` を置き換える", () => {
  const content = approvalContent(
    approval({ toolName: "a`" + "b".repeat(200) }),
  );
  const head = content.split("\n")[0] ?? "";
  assert.equal(head, `承認を求めている: \`a'${"b".repeat(98)}\``);
});

test("approvalContent: description は 500 文字で切る", () => {
  const content = approvalContent(approval({ description: "d".repeat(900) }));
  assert.ok(content.includes("d".repeat(500)));
  assert.ok(!content.includes("d".repeat(501)));
});

test("approvalContent: rules は 300 文字に収め、省いたら注記する", () => {
  const rules = Array.from({ length: 30 }, (_, i) => `Bash(command-${i}:*)`);
  const content = approvalContent(approval({ rules }));
  const block = content.slice(
    content.indexOf("\n`Bash"),
    content.indexOf("\n(規則の一部を省略)"),
  );
  assert.ok(block.length <= 301);
  assert.ok(content.includes("(規則の一部を省略)"));
  // インラインコードが途中で閉じない。
  assert.equal(block.split("`").length % 2, 1);
  assert.ok(content.length <= 2000);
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
      assert.ok(content.includes(value), value);
    }
    for (const value of omitted) {
      assert.ok(!content.includes(value), value);
    }
    assert.ok(
      content.includes(notice),
      JSON.stringify(rules.map((r) => r.length)),
    );
  }
  const fit = approvalContent(approval({ rules: ["r".repeat(293), "x"] }));
  assert.ok(fit.includes("`x`"));
  assert.ok(!fit.includes(notice));
});

test("approvalContent: rules が空配列なら規則の節を出さない", () => {
  assert.ok(!approvalContent(approval({ rules: [] })).includes("常に許可"));
});

test("approvalContent: 上限ちょうどまでは切らず、超えたら注記を付けて 2000 以下にする", () => {
  const empty = approvalContent(approval({ input: { v: "" } }));
  const room = 2000 - empty.length;
  const exact = approvalContent(approval({ input: { v: "x".repeat(room) } }));
  assert.equal(exact.length, 2000);
  assert.ok(!exact.includes("省略"));

  const over = approvalContent(
    approval({ input: { v: "x".repeat(room + 1) } }),
  );
  assert.ok(over.length <= 2000);
  assert.match(over, /\n\(残り \d+ 文字を省略\)$/);
  assert.ok(over.includes("\n```\n(残り"));
});

test("approvalContent: 長い input は切り詰め、残りの文字数が合う", () => {
  const input = { v: "y".repeat(10_000) };
  const total = JSON.stringify(input, null, 2).length;
  const content = approvalContent(approval({ input }));
  assert.ok(content.length <= 2000);
  const match = /\(残り (\d+) 文字を省略\)$/.exec(content);
  assert.ok(match);
  const shown = /```json\n([\s\S]*)\n```\n/.exec(content)?.[1] ?? "";
  assert.equal(shown.length + Number(match[1]), total);
});

test("approvalContent: input の ``` でコードブロックが壊れない", () => {
  const content = approvalContent(approval({ input: { v: "```\nboom\n```" } }));
  const fences = content.match(/```/g) ?? [];
  assert.equal(fences.length, 2);
});

test("approvalContent: description の ``` や切り詰めでコードブロックが壊れない", () => {
  for (const description of [
    "前\n```js\nconst a = 1;",
    `${"a".repeat(497)}\`\`\`js`,
    "`".repeat(600),
  ]) {
    const content = approvalContent(approval({ description }));
    const jsonAt = content.indexOf("```json");
    assert.ok(jsonAt >= 0);
    // input の囲い以外に ``` が無い。
    assert.ok(!content.slice(0, jsonAt).includes("```"), description);
    assert.equal(content.split("```json").length - 1, 1);
    assert.equal(content.split("```").length - 1, 2);
    assert.ok(content.length <= 2000);
  }
});

test("approvalContent: surrogate pair を割らない", () => {
  const content = approvalContent(
    approval({ input: { v: "😀".repeat(3000) } }),
  );
  assert.ok(content.length <= 2000);
  // 孤立した surrogate が無い。
  assert.ok(
    !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
      content,
    ),
  );
});

test("approvalComponents: rules の有無でボタンを出し分ける", () => {
  const labels = (a: Approval) =>
    approvalComponents("k1", a)
      .flatMap((row) => row.toJSON().components)
      .map((c) => (c as { label: string }).label);
  assert.deepEqual(labels(approval()), ["許可", "拒否", "理由を付けて拒否"]);
  assert.deepEqual(labels(approval({ rules: ["r"] })), [
    "許可",
    "常に許可",
    "拒否",
    "理由を付けて拒否",
  ]);
  assert.deepEqual(labels(approval({ rules: [] })), [
    "許可",
    "拒否",
    "理由を付けて拒否",
  ]);
});

test("approvalComponents: custom_id に鍵と操作が入る", () => {
  const rows = approvalComponents("k1", approval({ rules: ["r"] }));
  assert.equal(rows.length, 1);
  const ids = rows[0]
    ?.toJSON()
    .components.map((c) => (c as { custom_id: string }).custom_id);
  assert.deepEqual(ids, [
    "ap:k1:allow",
    "ap:k1:always",
    "ap:k1:deny",
    "ap:k1:reason",
  ]);
});

test("reasonModal: 必須の Paragraph の text input を Label の中に置く", () => {
  const json = reasonModal("k1").toJSON();
  assert.equal(json.custom_id, "ap:k1:reasonModal");
  assert.ok(json.title.length <= 45);
  assert.equal(json.components.length, 1);
  const label = json.components[0] as {
    component: { custom_id: string; required?: boolean; style: number };
  };
  assert.equal(label.component.custom_id, "comment");
  assert.equal(label.component.required, true);
  assert.equal(label.component.style, 2);
});

test("approvalResultContent: outcome ごとの表示", () => {
  const a = approval();
  const head = "承認を求めていた: `Bash`";
  assert.equal(
    approvalResultContent(a, { kind: "resolved" }),
    `${head}\n許可された。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "rejected", reason: "declined" }),
    `${head}\n拒否された。`,
  );
  assert.equal(
    approvalResultContent(a, {
      kind: "rejected",
      reason: "declined",
      comment: "だめ",
    }),
    `${head}\n拒否された。\n理由: だめ`,
  );
  assert.equal(
    approvalResultContent(a, {
      kind: "rejected",
      reason: "declined",
      comment: "  ",
    }),
    `${head}\n拒否された。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "rejected", reason: "expired" }),
    `${head}\n期限が切れた。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "rejected", reason: "cancelled" }),
    `${head}\n打ち切られた。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "invalid" }),
    `${head}\nこの投稿は無効になった。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "stopped" }),
    `${head}\nclient を止めた。待ちが残っていれば、起動し直したときに新しい投稿が出る。`,
  );
  assert.equal(
    approvalResultContent(a, { kind: "lost" }),
    `${head}\n期限を過ぎた。結果は受け取れなかった。`,
  );
});

test("approvalResultContent: 長い理由は 2000 以下に切る", () => {
  const content = approvalResultContent(approval(), {
    kind: "rejected",
    reason: "declined",
    comment: "c".repeat(5000),
  });
  assert.equal(content.length, 2000);
});

test("staleContent: 元の本文に無効の注記を足し、2000 以下に収める", () => {
  assert.equal(staleContent("本文"), "本文\n\nこの投稿は無効になった。");
  assert.equal(staleContent("x".repeat(2000)).length, 2000);
  assert.ok(
    staleContent("x".repeat(2000)).endsWith("この投稿は無効になった。"),
  );
});
