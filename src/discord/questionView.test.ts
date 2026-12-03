import assert from "node:assert/strict";
import { test } from "node:test";
import type { Question } from "../server/state.ts";
import { emptyDraft } from "./questionDraft.ts";
import {
  MULTI_MIN_VALUES,
  declineModal,
  questionComponents,
  questionContent,
  questionResultContent,
  textModal,
} from "./questionView.ts";

type Item = Question["questions"][number];

function item(overrides: Partial<Item> = {}): Item {
  return {
    question: "どれにする",
    header: "方針",
    options: [
      { label: "a", description: "説明 a" },
      { label: "b", description: "" },
    ],
    multiSelect: false,
    ...overrides,
  };
}

function question(items: Item[] = [item()]): Question {
  return {
    id: "q1",
    conversation: { id: "discord:100", config: {} as never },
    questions: items,
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
  };
}

const json = (row: { toJSON(): unknown }) => row.toJSON() as any;

test("questionContent: 見出し・期限・各問いの順に並び、未回答を示す", () => {
  const q = question([item(), item({ header: "二つ目" })]);
  const lines = questionContent(q, emptyDraft(q)).split("\n");
  const seconds =
    Temporal.Instant.from("2030-01-01T00:10:00Z").epochMilliseconds / 1000;
  assert.equal(lines[0], "質問がある");
  assert.equal(lines[1], `期限: <t:${seconds}:R> (<t:${seconds}:f>)`);
  assert.ok(lines.includes("Q1. 方針"));
  assert.ok(lines.includes("Q2. 二つ目"));
  assert.equal(lines.filter((l) => l === "未回答").length, 2);
});

test("questionContent: 選んだ label と入れた文を示す", () => {
  const q = question();
  const content = questionContent(q, [{ selected: [0, 1], text: "文" }]);
  assert.ok(content.includes("選択: a、b"));
  assert.ok(content.includes("入力: 文"));
  assert.ok(!content.includes("未回答"));
});

test("questionContent: 4 問で長い入力でも 2000 文字に収まる", () => {
  const long = "あ".repeat(5000);
  const big = item({
    question: long,
    header: long,
    multiSelect: true,
    options: [1, 2, 3, 4].map((n) => ({
      label: `${n}${long}`,
      description: long,
    })),
  });
  const q = question([big, big, big, big]);
  const content = questionContent(
    q,
    [0, 1, 2, 3].map(() => ({ selected: [0, 1, 2, 3], text: long })),
  );
  assert.ok(content.length <= 2000, String(content.length));
  assert.ok(content.startsWith("質問がある"));
});

test("questionComponents: 問いごとの select と、末尾のボタンの行", () => {
  const q = question([item(), item({ multiSelect: true })]);
  const rows = questionComponents("k1", q, emptyDraft(q)).map(json);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].components[0].custom_id, "qs:k1:sel:0");
  assert.equal(rows[1].components[0].custom_id, "qs:k1:sel:1");
  assert.deepEqual(
    rows[2].components.map((c: any) => [c.custom_id, c.label]),
    [
      ["qs:k1:send", "送信"],
      ["qs:k1:text", "自由入力"],
      ["qs:k1:decline", "断る"],
    ],
  );
});

test("questionComponents: 単一選択は 1 つ、複数選択は定数から件数まで", () => {
  const q = question([item(), item({ multiSelect: true })]);
  const rows = questionComponents("k1", q, emptyDraft(q)).map(json);
  assert.equal(rows[0].components[0].min_values, 1);
  assert.equal(rows[0].components[0].max_values, 1);
  assert.equal(rows[1].components[0].min_values, MULTI_MIN_VALUES);
  assert.equal(rows[1].components[0].max_values, 2);
});

test("questionComponents: 選択肢の value・default・description", () => {
  const q = question();
  const [row] = questionComponents("k1", q, [{ selected: [1], text: "" }]).map(
    json,
  );
  const options = row.components[0].options;
  assert.deepEqual(
    options.map((o: any) => [o.value, o.label, !!o.default]),
    [
      ["0", "a", false],
      ["1", "b", true],
    ],
  );
  assert.equal(options[0].description, "説明 a");
  // 空の description は付けない (builders は空文字で例外になる)。
  assert.equal("description" in options[1], false);
});

test("questionComponents: placeholder・label・description を切り詰める", () => {
  const long = "あ".repeat(300);
  const q = question([
    item({
      header: long,
      options: [
        { label: long, description: long },
        { label: "", description: "" },
      ],
    }),
  ]);
  const [row] = questionComponents("k1", q, emptyDraft(q)).map(json);
  const menu = row.components[0];
  assert.equal(menu.placeholder.length, 150);
  assert.equal(menu.options[0].label.length, 100);
  assert.equal(menu.options[0].description.length, 100);
  // 空の label は builders が受けないので代わりの表示にする。
  assert.equal(menu.options[1].label, "(空)");
});

test("textModal: 問いごとに text input を 1 つ持ち、入れた文を value に入れる", () => {
  const q = question([item(), item({ header: "あ".repeat(100) })]);
  const modal = json(
    textModal("k1", q, [
      { selected: [], text: "既存" },
      { selected: [], text: "" },
    ]),
  );
  assert.equal(modal.custom_id, "qs:k1:textModal");
  assert.equal(modal.components.length, 2);
  const [first, second] = modal.components;
  assert.equal(first.component.custom_id, "q0");
  assert.equal(first.component.value, "既存");
  assert.equal(first.component.required, false);
  assert.equal(second.component.custom_id, "q1");
  assert.equal("value" in second.component, false);
  assert.equal(second.label.length, 45);
});

test("textModal: 問いの文を description に入れ、空なら description を持たない", () => {
  const q = question([
    item({ question: "どれにする" }),
    item({ question: "" }),
  ]);
  const modal = json(textModal("k1", q, emptyDraft(q)));
  const [first, second] = modal.components;
  assert.equal(first.description, "どれにする");
  assert.equal("description" in second, false);
});

test("declineModal: 任意の理由の入力を 1 つ持つ", () => {
  const modal = json(declineModal("k1"));
  assert.equal(modal.custom_id, "qs:k1:declineModal");
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].component.custom_id, "comment");
  assert.equal(modal.components[0].component.required, false);
});

test("questionResultContent: outcome ごとの表示", () => {
  const q = question([item(), item({ header: "二つ目" })]);
  const resolved = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: ["a"] }, { text: "文" }],
  });
  assert.ok(resolved.startsWith("質問があった\n答えた。"));
  assert.ok(resolved.includes("Q1. 方針\n選択: a"));
  assert.ok(resolved.includes("Q2. 二つ目\n入力: 文"));

  const declined = questionResultContent(q, {
    kind: "rejected",
    reason: "declined",
    comment: "だめ",
  });
  assert.ok(declined.includes("Q1. 方針"));
  assert.ok(declined.includes("断った。\n理由: だめ"));
  assert.ok(
    !questionResultContent(q, {
      kind: "rejected",
      reason: "declined",
      comment: "  ",
    }).includes("理由"),
  );
  assert.ok(
    questionResultContent(q, { kind: "rejected", reason: "expired" }).includes(
      "期限が切れた。",
    ),
  );
  assert.ok(
    questionResultContent(q, {
      kind: "rejected",
      reason: "cancelled",
    }).includes("打ち切られた。"),
  );
  assert.ok(
    questionResultContent(q, { kind: "invalid" }).includes(
      "この投稿は無効になった。",
    ),
  );
  assert.ok(
    questionResultContent(q, { kind: "stopped" }).includes(
      "client を止めた。待ちが残っていれば、起動し直したときに新しい投稿が出る。",
    ),
  );
  assert.ok(
    questionResultContent(q, { kind: "lost" }).includes(
      "期限を過ぎた。結果は受け取れなかった。",
    ),
  );
});

test("questionResultContent: 長い答えでも 2000 文字に収まる", () => {
  const long = "あ".repeat(5000);
  const q = question([item(), item(), item(), item()]);
  const answers = [0, 1, 2, 3].map(() => ({
    labels: [long, long],
    text: long,
  }));
  assert.ok(
    questionResultContent(q, { kind: "resolved", answers }).length <= 2000,
  );
});

test("本文に出す header・label・comment・question・文の ``` は escape し、2000 文字に収める", () => {
  const fence = "```";
  const q = question([
    item({
      question: `前${fence}後`,
      header: `見出し${fence}`,
      options: [
        { label: `ラベル${fence}`, description: "" },
        { label: "b", description: "" },
      ],
    }),
  ]);
  const draft = emptyDraft(q);
  draft[0] = { selected: [0], text: `文${fence}終` };
  const content = questionContent(q, draft);
  assert.ok(!content.includes(fence));
  assert.ok(content.length <= 2000);

  const resolved = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: [`ラベル${fence}`], text: `文${fence}終` }],
  });
  assert.ok(!resolved.includes(fence));
  const declined = questionResultContent(q, {
    kind: "rejected",
    reason: "declined",
    comment: fence.repeat(1000),
  });
  assert.ok(!declined.includes(fence));
  assert.ok(declined.length <= 2000);
  const long = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: [fence.repeat(500)], text: fence.repeat(500) }],
  });
  assert.ok(!long.includes(fence));
  assert.ok(long.length <= 2000);
});
