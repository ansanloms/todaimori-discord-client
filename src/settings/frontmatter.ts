import { parse } from "yaml";
import { messageOf } from "../error-message.ts";

export type SplitResult = { frontmatter: string | null; body: string };

const DELIMITER = /^---[ \t]*$/;

// 先頭の frontmatter と本文を分ける。frontmatter は 1 行目が "---" のときだけ存在する。
export function splitFrontmatter(text: string): SplitResult {
  // BOM を取り除き、改行を LF へ揃える。以降は LF だけを前提にする。
  const source = (text.startsWith("﻿") ? text.slice(1) : text).replaceAll(
    "\r\n",
    "\n",
  );
  const lines = source.split("\n");

  if (!DELIMITER.test(lines[0] ?? "")) {
    return { frontmatter: null, body: source.trim() };
  }

  const closeIndex = lines.findIndex(
    (line, index) => index > 0 && DELIMITER.test(line),
  );
  if (closeIndex === -1) {
    throw new Error("frontmatter を閉じる --- が無い。");
  }

  return {
    frontmatter: lines.slice(1, closeIndex).join("\n"),
    body: lines
      .slice(closeIndex + 1)
      .join("\n")
      .trim(),
  };
}

// frontmatter の YAML を mapping として解析する。中身が無ければ空の mapping を返す。
export function parseFrontmatter(
  yamlText: string | null,
): Record<string, unknown> {
  if (yamlText === null) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = parse(yamlText);
  } catch (error) {
    const message = messageOf(error);
    throw new Error(`frontmatter の YAML を解析できない: ${message}`, {
      cause: error,
    });
  }

  if (parsed === null || parsed === undefined) {
    return {};
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("frontmatter は mapping である必要がある。");
  }
  return parsed as Record<string, unknown>;
}
