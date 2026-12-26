import { expect, test } from "bun:test";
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
  expect(lines[0]).toBe("質問がある");
  expect(lines[1]).toBe(`期限: <t:${seconds}:R> (<t:${seconds}:f>)`);
  expect(lines.includes("Q1. 方針")).toBe(true);
  expect(lines.includes("Q2. 二つ目")).toBe(true);
  expect(lines.filter((l) => l === "未回答").length).toBe(2);
});

test("questionContent: 選んだ label と入れた文を示す", () => {
  const q = question();
  const content = questionContent(q, [{ selected: [0, 1], text: "文" }]);
  expect(content.includes("選択: a、b")).toBe(true);
  expect(content.includes("入力: 文")).toBe(true);
  expect(!content.includes("未回答")).toBe(true);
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
  expect(content.length <= 2000, String(content.length)).toBe(true);
  expect(content.startsWith("質問がある")).toBe(true);
});

test("questionComponents: 問いごとの select と、末尾のボタンの行", () => {
  const q = question([item(), item({ multiSelect: true })]);
  const rows = questionComponents("k1", q, emptyDraft(q)).map(json);
  expect(rows.length).toBe(3);
  expect(rows[0].components[0].custom_id).toBe("qs:k1:sel:0");
  expect(rows[1].components[0].custom_id).toBe("qs:k1:sel:1");
  expect(
    rows[2].components.map((c: any) => [c.custom_id, c.label]),
  ).toStrictEqual([
    ["qs:k1:send", "送信"],
    ["qs:k1:text", "自由入力"],
    ["qs:k1:decline", "断る"],
  ]);
});

test("questionComponents: 単一選択は 1 つ、複数選択は定数から件数まで", () => {
  const q = question([item(), item({ multiSelect: true })]);
  const rows = questionComponents("k1", q, emptyDraft(q)).map(json);
  expect(rows[0].components[0].min_values).toBe(1);
  expect(rows[0].components[0].max_values).toBe(1);
  expect(rows[1].components[0].min_values).toBe(MULTI_MIN_VALUES);
  expect(rows[1].components[0].max_values).toBe(2);
});

test("questionComponents: 選択肢の value・default・description", () => {
  const q = question();
  const [row] = questionComponents("k1", q, [{ selected: [1], text: "" }]).map(
    json,
  );
  const options = row.components[0].options;
  expect(
    options.map((o: any) => [o.value, o.label, !!o.default]),
  ).toStrictEqual([
    ["0", "a", false],
    ["1", "b", true],
  ]);
  expect(options[0].description).toBe("説明 a");
  // 空の description は付けない (builders は空文字で例外になる)。
  expect("description" in options[1]).toBe(false);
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
  expect(menu.placeholder.length).toBe(150);
  expect(menu.options[0].label.length).toBe(100);
  expect(menu.options[0].description.length).toBe(100);
  // 空の label は builders が受けないので代わりの表示にする。
  expect(menu.options[1].label).toBe("(空)");
});

test("textModal: 問いごとに text input を 1 つ持ち、入れた文を value に入れる", () => {
  const q = question([item(), item({ header: "あ".repeat(100) })]);
  const modal = json(
    textModal("k1", q, [
      { selected: [], text: "既存" },
      { selected: [], text: "" },
    ]),
  );
  expect(modal.custom_id).toBe("qs:k1:textModal");
  expect(modal.components.length).toBe(2);
  const [first, second] = modal.components;
  expect(first.component.custom_id).toBe("q0");
  expect(first.component.value).toBe("既存");
  expect(first.component.required).toBe(false);
  expect(second.component.custom_id).toBe("q1");
  expect("value" in second.component).toBe(false);
  expect(second.label.length).toBe(45);
});

test("textModal: 問いの文を description に入れ、空なら description を持たない", () => {
  const q = question([
    item({ question: "どれにする" }),
    item({ question: "" }),
  ]);
  const modal = json(textModal("k1", q, emptyDraft(q)));
  const [first, second] = modal.components;
  expect(first.description).toBe("どれにする");
  expect("description" in second).toBe(false);
});

test("declineModal: 任意の理由の入力を 1 つ持つ", () => {
  const modal = json(declineModal("k1"));
  expect(modal.custom_id).toBe("qs:k1:declineModal");
  expect(modal.components.length).toBe(1);
  expect(modal.components[0].component.custom_id).toBe("comment");
  expect(modal.components[0].component.required).toBe(false);
});

test("questionResultContent: outcome ごとの表示", () => {
  const q = question([item(), item({ header: "二つ目" })]);
  const resolved = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: ["a"] }, { text: "文" }],
  });
  expect(resolved.startsWith("質問があった\n答えた。")).toBe(true);
  expect(resolved.includes("Q1. 方針\n選択: a")).toBe(true);
  expect(resolved.includes("Q2. 二つ目\n入力: 文")).toBe(true);

  const declined = questionResultContent(q, {
    kind: "rejected",
    reason: "declined",
    comment: "だめ",
  });
  expect(declined.includes("Q1. 方針")).toBe(true);
  expect(declined.includes("断った。\n理由: だめ")).toBe(true);
  expect(
    !questionResultContent(q, {
      kind: "rejected",
      reason: "declined",
      comment: "  ",
    }).includes("理由"),
  ).toBe(true);
  expect(
    questionResultContent(q, { kind: "rejected", reason: "expired" }).includes(
      "期限が切れた。",
    ),
  ).toBe(true);
  expect(
    questionResultContent(q, {
      kind: "rejected",
      reason: "cancelled",
    }).includes("打ち切られた。"),
  ).toBe(true);
  expect(
    questionResultContent(q, { kind: "invalid" }).includes(
      "この投稿は無効になった。",
    ),
  ).toBe(true);
  expect(
    questionResultContent(q, { kind: "stopped" }).includes(
      "client を止めた。待ちが残っていれば、起動し直したときに新しい投稿が出る。",
    ),
  ).toBe(true);
  expect(
    questionResultContent(q, { kind: "lost" }).includes(
      "期限を過ぎた。結果は受け取れなかった。",
    ),
  ).toBe(true);
});

test("questionResultContent: 長い答えでも 2000 文字に収まる", () => {
  const long = "あ".repeat(5000);
  const q = question([item(), item(), item(), item()]);
  const answers = [0, 1, 2, 3].map(() => ({
    labels: [long, long],
    text: long,
  }));
  expect(
    questionResultContent(q, { kind: "resolved", answers }).length <= 2000,
  ).toBe(true);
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
  expect(!content.includes(fence)).toBe(true);
  expect(content.length <= 2000).toBe(true);

  const resolved = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: [`ラベル${fence}`], text: `文${fence}終` }],
  });
  expect(!resolved.includes(fence)).toBe(true);
  const declined = questionResultContent(q, {
    kind: "rejected",
    reason: "declined",
    comment: fence.repeat(1000),
  });
  expect(!declined.includes(fence)).toBe(true);
  expect(declined.length <= 2000).toBe(true);
  const long = questionResultContent(q, {
    kind: "resolved",
    answers: [{ labels: [fence.repeat(500)], text: fence.repeat(500) }],
  });
  expect(!long.includes(fence)).toBe(true);
  expect(long.length <= 2000).toBe(true);
});
