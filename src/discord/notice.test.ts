import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDropped, formatFailure, formatNotice } from "./notice.ts";
import { CONTENT_LIMIT } from "./text.ts";

test("formatFailure: 原因があれば、見出しの後に原因の段を並べる", () => {
  assert.equal(
    formatFailure({ heading: "見出し", cause: "理由" }),
    "見出し\n原因:\n```\n理由\n```",
  );
});

test("formatFailure: 原因が無い・空・空白だけなら見出しだけになる", () => {
  for (const cause of [undefined, "", "  \n "]) {
    assert.equal(formatFailure({ heading: "見出し", cause }), "見出し");
  }
});

test("formatFailure: 原因が文字列でない (null・数値) なら、例外にせず見出しだけになる", () => {
  for (const cause of [null, 123]) {
    assert.equal(
      formatFailure({ heading: "見出し", cause: cause as unknown as string }),
      "見出し",
    );
  }
});

test("formatFailure: コードフェンスを含む原因でも、囲みが途中で閉じない", () => {
  const text = formatFailure({ heading: "見出し", cause: "a\n```\nb" });
  const fences = text.split("\n").filter((l) => l === "```");
  assert.equal(fences.length, 2);
});

test("formatFailure: 1000 文字を超える原因は切る", () => {
  const text = formatFailure({ heading: "見出し", cause: "あ".repeat(5000) });
  assert.equal(text.includes("あ".repeat(1000)), true);
  assert.equal(text.includes("あ".repeat(1001)), false);
});

test("formatFailure: 見出しと原因が長くても全体は 2000 文字以内に収まる", () => {
  const text = formatFailure({
    heading: "見".repeat(5000),
    cause: "あ".repeat(5000),
  });
  assert.ok(text.length <= CONTENT_LIMIT);
});

test("formatNotice: 定期実行の名前をインラインコードにした見出しにする", () => {
  assert.equal(
    formatNotice({ kind: "scheduler-failure", name: "daily", cause: "x" }),
    "定期実行 `daily` の入力を server へ送れなかった。\n原因:\n```\nx\n```",
  );
});

test("formatDropped: 名前をインラインコードにし、種別が無ければ種別不明と書く", () => {
  assert.equal(
    formatDropped([
      {
        name: "a`b.mp4",
        contentType: "video/mp4",
        reason: "対応していない種別",
      },
      { name: "z", contentType: null, reason: "大きすぎる" },
    ]),
    "次の添付ファイルは送れなかった。\n- `a'b.mp4` (`video/mp4`): 対応していない種別\n- `z` (種別不明): 大きすぎる",
  );
});

test("formatDropped: 種別が空文字や空白だけなら種別不明と書く", () => {
  assert.equal(
    formatDropped([
      { name: "a", contentType: "", reason: "r1" },
      { name: "b", contentType: "  ", reason: "r2" },
    ]),
    "次の添付ファイルは送れなかった。\n- `a` (種別不明): r1\n- `b` (種別不明): r2",
  );
});

test("formatDropped: 2000 文字を超えるなら載る件数だけを載せ、省いた件数を末尾に書く", () => {
  const files = Array.from({ length: 100 }, (_, i) => ({
    name: `file-${i}`,
    contentType: null,
    reason: "あ".repeat(100),
  }));
  const text = formatDropped(files);
  assert.ok(text.length <= CONTENT_LIMIT);
  const omitted = /\(ほか (\d+) 件\)$/.exec(text);
  assert.ok(omitted);
  const shown = text.split("\n").filter((l) => l.startsWith("- ")).length;
  assert.equal(shown + Number(omitted[1]), 100);
});

test("formatDropped: 合計が 2000 文字以内に収まるなら、予備を取らず全件を載せる", () => {
  const files = Array.from({ length: 6 }, () => ({
    name: "f",
    contentType: null,
    reason: "あ".repeat(314),
  }));
  const text = formatDropped(files);
  assert.ok(text.length > 1971 && text.length <= CONTENT_LIMIT);
  assert.ok(!text.includes("(ほか"));
  assert.equal(text.split("\n").filter((l) => l.startsWith("- ")).length, 6);
});

test("formatDropped: 種別もインラインコードにし、100 文字で切る", () => {
  const text = formatDropped([
    { name: "a", contentType: "x`y\n*_~" + "z".repeat(200), reason: "r" },
  ]);
  const line = text.split("\n")[1] ?? "";
  assert.ok(line.startsWith("- `a` (`x'y"));
  assert.ok(!line.includes("z".repeat(101)));
  assert.equal(text.split("\n").length, 2);
  assert.ok(text.length <= CONTENT_LIMIT);
});

test("formatNotice: 定期実行の処理の失敗は、処理の見出しにする", () => {
  assert.equal(
    formatNotice({
      kind: "scheduler-failure",
      name: "daily",
      stage: "process",
    }),
    "定期実行 `daily` の処理に失敗した。",
  );
});
