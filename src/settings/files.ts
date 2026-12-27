import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseFrontmatter, splitFrontmatter } from "./frontmatter.ts";

export const EXTENSION = ".md";
export const GENERAL_FILE_NAME = "general.md";

export type Entry = { fileName: string; filePath: string };

// 対象は ".md" で終わり "." で始まらない通常ファイルだけ。辞書順に返す。
// ディレクトリを読めなければ投げる。エントリごとの stat の失敗は errors に足して続ける。
async function listMarkdownFiles(
  dir: string,
  errors: string[],
): Promise<Entry[]> {
  const names = (await readdir(dir)).sort();
  const entries: Entry[] = [];
  for (const fileName of names) {
    if (fileName.startsWith(".") || !fileName.endsWith(EXTENSION)) {
      continue;
    }
    const filePath = path.join(dir, fileName);
    try {
      if ((await stat(filePath)).isFile()) {
        entries.push({ fileName, filePath });
      }
    } catch (error) {
      errors.push(`${filePath}: ${describeError(error)}`);
    }
  }
  return entries;
}

export type Parsed = { frontmatter: Record<string, unknown>; body: string };

export async function readMarkdown(filePath: string): Promise<Parsed> {
  const text = await Bun.file(filePath).text();
  const { frontmatter, body } = splitFrontmatter(text);
  return { frontmatter: parseFrontmatter(frontmatter), body };
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 存在しないときだけ無いものとして扱い、空の一覧を返す。それ以外の失敗は errors に積む。
export async function listOptionalDir(
  dir: string,
  errors: string[],
): Promise<Entry[]> {
  try {
    return await listMarkdownFiles(dir, errors);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      errors.push(
        `設定ディレクトリ ${dir} が読めない: ${describeError(error)}`,
      );
    }
    return [];
  }
}

// 読めなければ errors に積んで null を返す。
export async function listRequiredDir(
  dir: string,
  errors: string[],
): Promise<Entry[] | null> {
  try {
    return await listMarkdownFiles(dir, errors);
  } catch (error) {
    errors.push(`設定ディレクトリ ${dir} が読めない: ${describeError(error)}`);
    return null;
  }
}
