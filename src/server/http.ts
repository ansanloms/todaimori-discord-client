// server が応答しないとき、要求が undici の既定 (300 秒) まで止まらないようにする打ち切り時間。
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

// 失敗した応答から detail (無ければ title) を取り出す。本文が JSON でなくても落ちない。
export async function readDetail(response: {
  json(): Promise<unknown>;
}): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null) {
      if ("detail" in body && typeof body.detail === "string") {
        return body.detail;
      }
      if ("title" in body && typeof body.title === "string") {
        return body.title;
      }
    }
  } catch {
    // 本文が無い、または JSON でない。detail 無しとして扱う。
  }
  return undefined;
}

// 呼ぶたびに新しい signal を作る。signal を使い回すと、全 request が最初の signal の期限を共有する。
// 後の request は残り時間が短くなり、期限を過ぎてから始めた request は即座に abort される。
export function timeoutInit(timeoutMs: number): {
  init: { signal: AbortSignal };
} {
  return { init: { signal: AbortSignal.timeout(timeoutMs) } };
}

export async function statusWithDetail(response: {
  status: number;
  json(): Promise<unknown>;
}): Promise<{ status: number; detail?: string }> {
  const detail = await readDetail(response);
  return detail === undefined
    ? { status: response.status }
    : { status: response.status, detail };
}
