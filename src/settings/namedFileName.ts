import { EXTENSION, GENERAL_FILE_NAME } from "./files.ts";
import { isSchedulerName } from "./schedulerId.ts";
import type { SchedulerFileName } from "./types.ts";

// server の ID の上限。
export const MAX_ID_LENGTH = 128;

// schedulers/ と tasks/ に共通のファイル名の解釈。ID の長さの見積もり (estimateId) だけが違う。
export function parseNamedFileName(
  fileName: string,
  estimateId: (name: string) => string,
): SchedulerFileName {
  if (fileName === GENERAL_FILE_NAME) {
    return { kind: "general" };
  }

  const rest = fileName.slice(0, -EXTENSION.length);
  const name = rest.slice(rest.lastIndexOf(".") + 1);
  if (name === "general") {
    throw new Error(`ファイル名 ${fileName} の名前 general は予約済みである。`);
  }
  if (!isSchedulerName(name)) {
    throw new Error(
      `ファイル名 ${fileName} の名前 "${name}" は英数字で始まり、英数字・_・:・- だけからなる必要がある。`,
    );
  }
  const id = estimateId(name);
  if (id.length > MAX_ID_LENGTH) {
    throw new Error(
      `ファイル名 ${fileName} の名前から作る ID ${id} が ${MAX_ID_LENGTH} 文字を超える。`,
    );
  }
  return { kind: "definition", name };
}
