import type { AppType } from "@ansanloms/todaimori-server";
import { hc } from "hono/client";

// サーバの型 (AppType) から型付きの RPC client を作る。
export function createApi(baseUrl: string) {
  return hc<AppType>(baseUrl);
}

export type Api = ReturnType<typeof createApi>;
