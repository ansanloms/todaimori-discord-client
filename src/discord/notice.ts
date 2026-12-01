import { CONTENT_LIMIT, escapeCodeFence, inline, truncate } from "./text.ts";

// 原因の文の上限。
const CAUSE_LIMIT = 1000;
// 見出し・ファイル名の上限。全体が CONTENT_LIMIT を超えないための見積もりに使う。
const HEADING_LIMIT = 500;
const NAME_LIMIT = 100;
const LINE_LIMIT = 400;

// 失敗の通知に出す内容。bridge/ は値として discord/ を import できないので、この形で渡して discord/ 側で文にする。
export type Notice =
  | {
      kind: "failure";
      // 見出しの文。
      heading: string;
      // 原因の文。無い、空、空白だけなら「原因:」の段を出さない。
      cause?: string;
    }
  | {
      kind: "scheduler-failure";
      // 定期実行の名前。
      name: string;
      // 見出しの区別。省く、または "send" なら入力を server へ送れなかった失敗。"process" は送信より前、または送信の外で落ちた失敗。
      stage?: "send" | "process";
      cause?: string;
    }
  | {
      kind: "dropped";
      files: {
        name: string;
        contentType: string | null;
        reason: string;
      }[];
    };

// 見出しと原因から通知の文を組み立てる。全体は CONTENT_LIMIT 以内に収まる。
export function formatFailure(input: {
  heading: string;
  cause?: string;
}): string {
  const lines = [truncate(input.heading, HEADING_LIMIT)];
  // server のイベントは実行時に型を検査していないので、文字列でない原因は無いものとして扱う。
  if (typeof input.cause === "string" && input.cause.trim() !== "") {
    const cause = truncate(escapeCodeFence(input.cause), CAUSE_LIMIT);
    lines.push("原因:", "```", cause, "```");
  }
  return lines.join("\n");
}

// 送れなかった添付の通知の文。載りきらない件数は末尾に書く。
export function formatDropped(
  files: Extract<Notice, { kind: "dropped" }>["files"],
): string {
  const head = "次の添付ファイルは送れなかった。";
  const lines = files.map((f) =>
    truncate(
      `- ${inline(truncate(f.name, NAME_LIMIT))} (${f.contentType === null || f.contentType.trim() === "" ? "種別不明" : inline(truncate(f.contentType, NAME_LIMIT))}): ${f.reason}`,
      LINE_LIMIT,
    ),
  );
  // 省く件数の行の分を残す。桁が増えても収まるよう余裕を持たせる。
  const RESERVE = 30;
  let text = head;
  let shown = 0;
  for (const [i, line] of lines.entries()) {
    const next = `${text}\n${line}`;
    // 最後の行は後ろに省略の行が要らないので、予備を取らない。
    const reserve = i === lines.length - 1 ? 0 : RESERVE;
    if (next.length + reserve > CONTENT_LIMIT) {
      break;
    }
    text = next;
    shown += 1;
  }
  return shown < lines.length
    ? `${text}\n(ほか ${lines.length - shown} 件)`
    : text;
}

export function formatNotice(notice: Notice): string {
  switch (notice.kind) {
    case "failure":
      return formatFailure(notice);
    case "scheduler-failure":
      return formatFailure({
        heading:
          notice.stage === "process"
            ? `定期実行 ${inline(truncate(notice.name, NAME_LIMIT))} の処理に失敗した。`
            : `定期実行 ${inline(truncate(notice.name, NAME_LIMIT))} の入力を server へ送れなかった。`,
        cause: notice.cause,
      });
    case "dropped":
      return formatDropped(notice.files);
  }
}
