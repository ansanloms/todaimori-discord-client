import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "./logging/logging.ts";
import type { ReloadOutcome } from "./reload.ts";

const RELOAD_STATUS_FILE = ".reload-status.json";

// 同時に書く呼び出し同士が一時ファイルを奪い合わないよう、書き込みごとに名前を変える。
let counter = 0;

// 直近の読み直しの結果を <configDir>/.reload-status.json に書く。server の agent が読む。
// 書きかけを読まれないよう、一時ファイルに書いてから rename する。
// dotfile なので、ローダも設定の監視も対象にしない。書き込みに失敗しても、warn を出して続ける。
export async function writeReloadStatus(
  configDir: string,
  outcome: ReloadOutcome,
  now: Temporal.Instant,
  logger: Logger,
): Promise<void> {
  const body = {
    kind: outcome.kind,
    message: outcome.kind === "done" ? null : outcome.message,
    warnings: outcome.kind === "load-failed" ? [] : outcome.settings.warnings,
    notices: outcome.kind === "load-failed" ? [] : outcome.notices,
    errors: outcome.kind === "done" ? outcome.sync.errors : [],
    at: now.toString(),
  };
  const path = join(configDir, RELOAD_STATUS_FILE);
  const tmp = `${path}.${process.pid}.${counter++}.tmp`;
  try {
    // Bun.write は既定で親ディレクトリを作る。設定ディレクトリが消えていたら失敗させる。
    await Bun.write(tmp, `${JSON.stringify(body, null, 2)}\n`, {
      createPath: false,
    });
    await rename(tmp, path);
  } catch (error) {
    logger.warn("読み直しの結果を書けなかった。", { err: error });
    // 失敗した書き込みの一時ファイルを残さない。消せなくても、本体の結果は変えない。
    await rm(tmp, { force: true }).catch(() => {});
  }
}
