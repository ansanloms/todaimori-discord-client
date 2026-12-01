import type { Api } from "./api.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS, readDetail } from "./http.ts";

export type ApprovalAnswer =
  | { answer: "allow" }
  | { answer: "allowAlways" }
  | { answer: "deny"; comment?: string };

export type QuestionAnswer =
  | {
      answer: "reply";
      answers: { labels?: string[]; text?: string }[];
    }
  | { answer: "decline"; comment?: string };

export type AnswerApi = {
  // 通信の失敗と打ち切りは reject のまま返す。呼び出し側が受ける。
  answerApproval(
    id: string,
    json: ApprovalAnswer,
  ): Promise<{ status: number; detail?: string }>;
  answerQuestion(
    id: string,
    json: QuestionAnswer,
  ): Promise<{ status: number; detail?: string }>;
};

export function createAnswerApi(
  api: Api,
  options: { requestTimeoutMs?: number } = {},
): AnswerApi {
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // 204 以外は detail (無ければ title) を付けて返す。
  const toResult = async (res: {
    status: number;
    json(): Promise<unknown>;
  }): Promise<{ status: number; detail?: string }> => {
    if (res.status === 204) {
      return { status: 204 };
    }
    const detail = await readDetail(res);
    return detail === undefined
      ? { status: res.status }
      : { status: res.status, detail };
  };

  return {
    async answerApproval(id, json) {
      return toResult(
        await api.approvals[":id"].answer.$post(
          { param: { id }, json },
          { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
        ),
      );
    },
    async answerQuestion(id, json) {
      return toResult(
        await api.questions[":id"].answer.$post(
          { param: { id }, json },
          { init: { signal: AbortSignal.timeout(requestTimeoutMs) } },
        ),
      );
    },
  };
}
