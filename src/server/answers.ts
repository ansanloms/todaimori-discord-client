import type { Api } from "./api.ts";

export type ApprovalAnswer =
  | { answer: "allow" }
  | { answer: "allowAlways" }
  | { answer: "deny"; comment?: string };

export type AnswerApi = {
  // 通信の失敗と打ち切りは reject のまま返す。呼び出し側が受ける。
  answerApproval(
    id: string,
    json: ApprovalAnswer,
  ): Promise<{ status: number; detail?: string }>;
};

// server が応答しないとき、答えの送信が undici の既定 (300 秒) まで止まらないようにする打ち切り時間。
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

// 失敗した応答から detail (無ければ title) を取り出す。本文が JSON でなくても落ちない。
async function readDetail(response: {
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

export function createAnswerApi(
  api: Api,
  options: { requestTimeoutMs?: number } = {},
): AnswerApi {
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  return {
    async answerApproval(id, json) {
      const res = await api.approvals[":id"].answer.$post(
        { param: { id }, json },
        { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
      );
      if (res.status === 204) {
        return { status: 204 };
      }
      const detail = await readDetail(res);
      return detail === undefined
        ? { status: res.status }
        : { status: res.status, detail };
    },
  };
}
