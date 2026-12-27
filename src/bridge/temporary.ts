import type { PlaceLookup } from "../discord/place.ts";
import type { Logger } from "../logging/logging.ts";
import type { Api } from "../server/api.ts";
import type { PermissionMode } from "../settings/load.ts";
import type { Place } from "../settings/resolve.ts";
import { replaceTemplateVariables } from "../settings/template.ts";
import type { ConversationConfig } from "./send.ts";

// 一時的な会話 (定期実行と task) が共有する処理。

// 一時的な会話を DELETE する関数を作る。
// DELETE して成功 (204・404) なら true。それ以外と例外は error のログを出して false。
export function createDeleteConversation(options: {
  api: Api;
  logger: Logger;
  // DELETE の打ち切り時間 (ミリ秒)。
  requestTimeoutMs: number;
}): (id: string) => Promise<boolean> {
  const { api, logger, requestTimeoutMs } = options;
  return async (id) => {
    try {
      const res = await api.conversations[":id"].$delete(
        { param: { id } },
        { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
      );
      if (res.status === 204 || res.status === 404) {
        return true;
      }
      logger.error("一時的な会話の削除に失敗した。", {
        "todaimori.conversation.id": id,
        "http.response.status_code": res.status,
      });
    } catch (error) {
      logger.error("一時的な会話の削除に失敗した。", {
        "todaimori.conversation.id": id,
        err: error,
      });
    }
    return false;
  };
}

// 送り先の検査の結果。通れば ok で場所を持つ。通らない理由は呼び出し側がログと応答に直す。
export type PlaceCheck =
  | { kind: "ok"; place: Place }
  // lookupPlace が reject した。存在しない channel は null ではなく reject になる。
  | { kind: "error"; error: unknown }
  | { kind: "missing" }
  | { kind: "unsendable" }
  | { kind: "guild-mismatch"; guildId: string | null };

// channel ID から場所を引き、送れる場所かを調べる。missing・unsendable・guild の不一致を弾く。
export async function checkPlace(
  lookupPlace: (channelId: string) => Promise<PlaceLookup>,
  guildId: string,
  channelId: string,
): Promise<PlaceCheck> {
  let lookup: PlaceLookup;
  try {
    lookup = await lookupPlace(channelId);
  } catch (error) {
    return { kind: "error", error };
  }
  if (lookup.kind === "missing") {
    return { kind: "missing" };
  }
  if (lookup.kind === "unsendable") {
    return { kind: "unsendable" };
  }
  if (lookup.guildId !== guildId) {
    return { kind: "guild-mismatch", guildId: lookup.guildId };
  }
  return { kind: "ok", place: lookup.place };
}

// 定義と general.md から PUT の config を組む関数を返す。
// model と effort は定義を先にし、無ければ general の値を使う。どちらかを決められなければ undefined を返す。
// テンプレート変数は返した関数の引数で渡す。呼び出し側が取得の時機を選べる。
export function resolveTemporaryConfig(
  definition: {
    model?: string;
    effort?: string;
    permissionMode?: PermissionMode;
  },
  general: {
    model?: string;
    effort?: string;
    permissionMode?: PermissionMode;
    body: string;
  } | null,
): ((vars: Record<string, string>) => ConversationConfig) | undefined {
  const model = definition.model ?? general?.model;
  const effort = definition.effort ?? general?.effort;
  if (model === undefined || effort === undefined) {
    return undefined;
  }
  const permissionMode = definition.permissionMode ?? general?.permissionMode;
  return (vars) => {
    const config: ConversationConfig = { model, effort };
    if (general !== null && general.body !== "") {
      config.systemPrompt = replaceTemplateVariables(general.body, vars);
    }
    if (permissionMode !== undefined) {
      config.permissionMode = permissionMode;
    }
    return config;
  };
}
