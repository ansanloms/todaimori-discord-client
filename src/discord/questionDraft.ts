import type { Question } from "../server/state.ts";
import type { Draft } from "./pending.ts";

export type BuiltAnswer = { labels?: string[]; text?: string };

export function emptyDraft(question: Question): Draft {
  return question.questions.map(() => ({ selected: [], text: "" }));
}

// select の values (添字の文字列) を当てる。範囲外や数値でない値は捨てる。
// 単一選択は、選んだら先の自由入力を消す。後の操作を優先する。
export function selectOptions(
  question: Question,
  draft: Draft,
  index: number,
  values: string[],
): Draft {
  const item = question.questions[index];
  const current = draft[index];
  if (item === undefined || current === undefined) {
    return draft;
  }
  const valid = new Set<number>();
  for (const value of values) {
    if (!/^\d+$/.test(value)) {
      continue;
    }
    const position = Number(value);
    if (position < item.options.length) {
      valid.add(position);
    }
  }
  const chosen = [...valid].sort((a, b) => a - b);
  const selected = item.multiSelect ? chosen : chosen.slice(0, 1);
  const text = !item.multiSelect && selected.length > 0 ? "" : current.text;
  return draft.map((entry, i) =>
    i === index ? { selected, text } : { ...entry },
  );
}

// modal の入力を当てる。空白だけは「無し」。
// 単一選択は、文が入ったら先の選択を消す。文が「無し」なら選択はそのまま。
export function setTexts(
  question: Question,
  draft: Draft,
  texts: string[],
): Draft {
  return draft.map((entry, i) => {
    const raw = texts[i] ?? "";
    const text = raw.trim() === "" ? "" : raw;
    const single = question.questions[i]?.multiSelect === false;
    const selected = single && text !== "" ? [] : [...entry.selected];
    return { selected, text };
  });
}

// 答えの無い問いの添字。
export function unanswered(question: Question, draft: Draft): number[] {
  const missing: number[] = [];
  for (let i = 0; i < question.questions.length; i++) {
    const entry = draft[i];
    if (
      entry === undefined ||
      (entry.selected.length === 0 && entry.text === "")
    ) {
      missing.push(i);
    }
  }
  return missing;
}

// server へ送る答え。添字から元の label を引き、重複を除く。値があるキーだけ持つ。
export function buildAnswers(question: Question, draft: Draft): BuiltAnswer[] {
  return question.questions.map((item, i) => {
    const entry = draft[i] ?? { selected: [], text: "" };
    const labels: string[] = [];
    for (const position of entry.selected) {
      const label = item.options[position]?.label;
      if (label !== undefined && !labels.includes(label)) {
        labels.push(label);
      }
    }
    const answer: BuiltAnswer = {};
    if (item.multiSelect) {
      if (labels.length > 0) {
        answer.labels = labels;
      }
      if (entry.text !== "") {
        answer.text = entry.text;
      }
      return answer;
    }
    // 単一選択は labels 1 つだけか text だけ。
    if (labels.length > 0) {
      answer.labels = labels.slice(0, 1);
    } else if (entry.text !== "") {
      answer.text = entry.text;
    }
    return answer;
  });
}
