import type { AppType } from "@ansanloms/todaimori-server";
import { hc } from "hono/client";

// サーバの型 (AppType) から型付きの RPC client を作る。
// options.fetch はテストで通信を差し替えるための口である。
export function createApi(baseUrl: string, options?: { fetch?: typeof fetch }) {
  return hc<AppType>(baseUrl, { fetch: options?.fetch });
}

export type Api = ReturnType<typeof createApi>;
