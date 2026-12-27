import { expect, test } from "bun:test";
import { formatDropped, formatFailure, formatNotice } from "./notice.ts";
import { CONTENT_LIMIT } from "./text.ts";

test("formatFailure: 原因があれば、見出しの後に原因の段を並べる", () => {
  expect(formatFailure({ heading: "見出し", cause: "理由" })).toBe(
    "見出し\n原因:\n```\n理由\n```",
  );
});

test("formatFailure: 原因が無い・空・空白だけなら見出しだけになる", () => {
  for (const cause of [undefined, "", "  \n "]) {
    expect(formatFailure({ heading: "見出し", cause })).toBe("見出し");
  }
});

test("formatFailure: 原因が文字列でない (null・数値) なら、例外にせず見出しだけになる", () => {
  for (const cause of [null, 123]) {
    expect(
      formatFailure({ heading: "見出し", cause: cause as unknown as string }),
    ).toBe("見出し");
  }
});

test("formatFailure: コードフェンスを含む原因でも、囲みが途中で閉じない", () => {
  const text = formatFailure({ heading: "見出し", cause: "a\n```\nb" });
  const fences = text.split("\n").filter((l) => l === "```");
  expect(fences.length).toBe(2);
});

test("formatFailure: 1000 文字を超える原因は切る", () => {
  const text = formatFailure({ heading: "見出し", cause: "あ".repeat(5000) });
  expect(text.includes("あ".repeat(1000))).toBe(true);
  expect(text.includes("あ".repeat(1001))).toBe(false);
});

test("formatFailure: 見出しと原因が長くても全体は 2000 文字以内に収まる", () => {
  const text = formatFailure({
    heading: "見".repeat(5000),
    cause: "あ".repeat(5000),
  });
  expect(text.length <= CONTENT_LIMIT).toBe(true);
});

test("formatNotice: 定期実行の名前をインラインコードにした見出しにする", () => {
  expect(
    formatNotice({ kind: "scheduler-failure", name: "daily", cause: "x" }),
  ).toBe(
    "定期実行 `daily` の入力を server へ送れなかった。\n原因:\n```\nx\n```",
  );
});

test("formatDropped: 名前をインラインコードにし、種別が無ければ種別不明と書く", () => {
  expect(
    formatDropped([
      {
        name: "a`b.mp4",
        contentType: "video/mp4",
        size: 1,
        reason: "対応していない種別",
      },
      { name: "z", contentType: null, size: 1, reason: "大きすぎる" },
    ]),
  ).toBe(
    "次の添付ファイルは送れなかった。\n- `a'b.mp4` (`video/mp4`): 対応していない種別\n- `z` (種別不明): 大きすぎる",
  );
});

test("formatDropped: 種別が空文字や空白だけなら種別不明と書く", () => {
  expect(
    formatDropped([
      { name: "a", contentType: "", size: 1, reason: "r1" },
      { name: "b", contentType: "  ", size: 1, reason: "r2" },
    ]),
  ).toBe(
    "次の添付ファイルは送れなかった。\n- `a` (種別不明): r1\n- `b` (種別不明): r2",
  );
});

test("formatDropped: 2000 文字を超えるなら載る件数だけを載せ、省いた件数を末尾に書く", () => {
  const files = Array.from({ length: 100 }, (_, i) => ({
    name: `file-${i}`,
    contentType: null,
    size: 1,
    reason: "あ".repeat(100),
  }));
  const text = formatDropped(files);
  expect(text.length <= CONTENT_LIMIT).toBe(true);
  const omitted = /\(ほか (\d+) 件\)$/.exec(text);
  expect(omitted).toBeTruthy();
  if (!omitted) {
    expect.unreachable();
  }
  const shown = text.split("\n").filter((l) => l.startsWith("- ")).length;
  expect(shown + Number(omitted[1])).toBe(100);
});

test("formatDropped: 合計が 2000 文字以内に収まるなら、予備を取らず全件を載せる", () => {
  const files = Array.from({ length: 6 }, () => ({
    name: "f",
    contentType: null,
    size: 1,
    reason: "あ".repeat(314),
  }));
  const text = formatDropped(files);
  expect(text.length > 1971 && text.length <= CONTENT_LIMIT).toBe(true);
  expect(!text.includes("(ほか")).toBe(true);
  expect(text.split("\n").filter((l) => l.startsWith("- ")).length).toBe(6);
});

test("formatDropped: 種別もインラインコードにし、100 文字で切る", () => {
  const text = formatDropped([
    {
      name: "a",
      contentType: "x`y\n*_~" + "z".repeat(200),
      size: 1,
      reason: "r",
    },
  ]);
  const line = text.split("\n")[1] ?? "";
  expect(line.startsWith("- `a` (`x'y")).toBe(true);
  expect(!line.includes("z".repeat(101))).toBe(true);
  expect(text.split("\n").length).toBe(2);
  expect(text.length <= CONTENT_LIMIT).toBe(true);
});

test("formatNotice: 定期実行の処理の失敗は、処理の見出しにする", () => {
  expect(
    formatNotice({
      kind: "scheduler-failure",
      name: "daily",
      stage: "process",
    }),
  ).toBe("定期実行 `daily` の処理に失敗した。");
});
