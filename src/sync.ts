import type { ExternalSyncResult } from "./bridge/external.ts";
import { errorReason } from "./bridge/send.ts";
import { messageOf } from "./error-message.ts";
import type { ReloadSyncResult } from "./reload.ts";
import type { SyncResult } from "./server/schedulers.ts";

// 定期実行の同期と external の会話の設定の送信をつなぐ。
// 定期実行の同期が投げても external は送り、投げた例外は external の後に投げ直す。
// sendExternal が false (guild の cache が埋まる前) なら external は送らない。
export async function syncSettings(options: {
  syncSchedulers: () => Promise<SyncResult>;
  syncExternal: () => Promise<ExternalSyncResult>;
  sendExternal: boolean;
}): Promise<ReloadSyncResult> {
  let result: SyncResult | undefined;
  let schedulerError: unknown;
  try {
    result = await options.syncSchedulers();
  } catch (error) {
    schedulerError = error;
  }
  let externalErrors: string[] = [];
  if (options.sendExternal) {
    try {
      externalErrors = (await options.syncExternal()).errors;
    } catch (error) {
      externalErrors = [
        `外部の会話の設定を送れなかった: ${errorReason(error)}`,
      ];
    }
  }
  if (result === undefined) {
    if (externalErrors.length === 0) {
      throw schedulerError;
    }
    throw new Error(
      `${messageOf(schedulerError)} (外部の会話の設定も送れなかった: ${externalErrors.join(" / ")})`,
      { cause: schedulerError },
    );
  }
  return {
    ...result,
    errors: [...result.errors, ...externalErrors],
    externalErrorCount: externalErrors.length,
  };
}
