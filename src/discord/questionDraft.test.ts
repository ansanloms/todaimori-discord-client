import assert from "node:assert/strict";
import { test } from "node:test";
import type { Question } from "../server/state.ts";
import {
  buildAnswers,
  emptyDraft,
  selectOptions,
  setTexts,
  unanswered,
} from "./questionDraft.ts";

const option = (label: string) => ({ label, description: "" });

// 0 問目は単一選択、1 問目は複数選択。
function question(): Question {
  return {
    id: "q1",
    conversation: { id: "discord:100", config: {} as never },
    questions: [
      {
        question: "どれ",
        header: "h0",
        options: [option("a"), option("b"), option("c")],
        multiSelect: false,
      },
      {
        question: "どれとどれ",
        header: "h1",
        options: [option("x"), option("y"), option("x")],
        multiSelect: true,
      },
    ],
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
  };
}

test("emptyDraft: 問いの数だけ空の項目を作る", () => {
  assert.deepEqual(emptyDraft(question()), [
    { selected: [], text: "" },
    { selected: [], text: "" },
  ]);
});

test("selectOptions: 単一選択は 1 つだけ持ち、複数選択は昇順で併せる", () => {
  const q = question();
  const draft = emptyDraft(q);
  assert.deepEqual(selectOptions(q, draft, 0, ["2"])[0]?.selected, [2]);
  assert.deepEqual(selectOptions(q, draft, 1, ["2", "0"])[1]?.selected, [0, 2]);
});

test("selectOptions: 範囲外・数値でない値は捨てる", () => {
  const q = question();
  const draft = emptyDraft(q);
  assert.deepEqual(
    selectOptions(q, draft, 1, ["9", "x", "-1", "1.5", "1", "1", "3"])[1]
      ?.selected,
    [1],
  );
  // 問いの範囲外は何も変えない。
  assert.deepEqual(selectOptions(q, draft, 5, ["0"]), draft);
});

test("selectOptions: draft に無い問い、問いに無い draft の項目は同じ draft を返す", () => {
  const q = question();
  const short = [{ selected: [], text: "" }];
  assert.equal(selectOptions(q, short, 1, ["0"]), short);
  const long = [...emptyDraft(q), { selected: [], text: "" }];
  assert.equal(selectOptions(q, long, 2, ["0"]), long);
});

test("selectOptions: 単一選択で有効な選択が無ければ自由入力を残す", () => {
  const q = question();
  const draft = [
    { selected: [], text: "文" },
    { selected: [], text: "" },
  ];
  assert.deepEqual(selectOptions(q, draft, 0, ["9"])[0], {
    selected: [],
    text: "文",
  });
});

test("selectOptions: 単一選択は選んだら自由入力を消し、複数選択は残す", () => {
  const q = question();
  const draft = [
    { selected: [], text: "文" },
    { selected: [], text: "文" },
  ];
  const next = selectOptions(q, selectOptions(q, draft, 1, ["0"]), 0, ["1"]);
  assert.deepEqual(next, [
    { selected: [1], text: "" },
    { selected: [0], text: "文" },
  ]);
});

test("selectOptions: 元の draft は書き換えない", () => {
  const q = question();
  const draft = emptyDraft(q);
  selectOptions(q, draft, 0, ["1"]);
  assert.deepEqual(draft, emptyDraft(q));
});

test("setTexts: 空白だけは無しにし、単一選択は文が入ったら選択を消す", () => {
  const q = question();
  const draft = [
    { selected: [1], text: "" },
    { selected: [0], text: "" },
  ];
  assert.deepEqual(setTexts(q, draft, ["  \n", "  "]), [
    { selected: [1], text: "" },
    { selected: [0], text: "" },
  ]);
  assert.deepEqual(setTexts(q, draft, ["文", "文"]), [
    { selected: [], text: "文" },
    { selected: [0], text: "文" },
  ]);
  // 足りない入力は無し。
  assert.deepEqual(
    setTexts(q, draft, []).map((e) => e.text),
    ["", ""],
  );
});

test("unanswered: 選択も文も無い問いの添字を返す", () => {
  const q = question();
  assert.deepEqual(unanswered(q, emptyDraft(q)), [0, 1]);
  assert.deepEqual(
    unanswered(q, [
      { selected: [0], text: "" },
      { selected: [], text: "文" },
    ]),
    [],
  );
  assert.deepEqual(
    unanswered(q, [
      { selected: [0], text: "" },
      { selected: [], text: "" },
    ]),
    [1],
  );
});

test("buildAnswers: 添字を label に直し、重複を除き、値があるキーだけ持つ", () => {
  const q = question();
  assert.deepEqual(
    buildAnswers(q, [
      { selected: [1], text: "" },
      { selected: [0, 1, 2], text: "" },
    ]),
    [{ labels: ["b"] }, { labels: ["x", "y"] }],
  );
});

test("buildAnswers: 単一選択は labels か text のどちらか、複数選択は併用する", () => {
  const q = question();
  assert.deepEqual(
    buildAnswers(q, [
      { selected: [], text: "文" },
      { selected: [1], text: "文" },
    ]),
    [{ text: "文" }, { labels: ["y"], text: "文" }],
  );
  // 単一選択で両方が入っていても labels だけを送る。
  assert.deepEqual(buildAnswers(q, [{ selected: [0], text: "文" }])[0], {
    labels: ["a"],
  });
});
