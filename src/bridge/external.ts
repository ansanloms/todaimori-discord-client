import type { Logger } from "../logger.ts";
import type { Api } from "../server/api.ts";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  readDetail,
  timeoutInit,
} from "../server/http.ts";
import type { Settings } from "../settings/load.ts";
import { resolveExternal } from "../settings/resolve.ts";
import { conversationConfig, errorReason, statusReason } from "./send.ts";

export type ExternalSyncResult = { put: number; errors: string[] };

// どのチャンネルにも紐付かない会話の設定を server へ PUT する。1 件の失敗で残りを止めない。
// ID が sender の扱う会話 ID と重ならないので、sender の直列キューには通さない。
export async function syncExternalConversations(options: {
  api: Api;
  conversations: Settings["conversations"];
  // guild だけの変数。channel を持たない会話なので forPlace は使わない。
  templateVars: () => Promise<Record<string, string>>;
  logger: Logger;
  requestTimeoutMs?: number;
}): Promise<ExternalSyncResult> {
  const { api, conversations, logger } = options;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const result: ExternalSyncResult = { put: 0, errors: [] };
  if (conversations.externals.size === 0) {
    return result;
  }
  const vars = await options.templateVars();

  for (const [id, external] of conversations.externals) {
    try {
      const res = await api.conversations[":id"].$put(
        {
          param: { id },
          json: {
            config: conversationConfig(
              resolveExternal(conversations, external),
              vars,
            ),
          },
        },
        timeoutInit(requestTimeoutMs),
      );
      if (res.status === 200 || res.status === 201) {
        result.put += 1;
        continue;
      }
      const detail = await readDetail(res);
      result.errors.push(
        `会話 ${id} の設定を送れなかった: ${statusReason(res.status, detail)}`,
      );
    } catch (error) {
      result.errors.push(
        `会話 ${id} の設定を送れなかった: ${errorReason(error)}`,
      );
    }
  }
  logger.info("外部の会話の設定を server へ送った。", {
    "todaimori.external.sync.put_count": result.put,
    "todaimori.external.sync.error_count": result.errors.length,
  });
  return result;
}
