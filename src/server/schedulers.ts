import type { Logger } from "../logger.ts";
import type { Api } from "./api.ts";
import type { SchedulerDefinition } from "../settings/load.ts";
import { schedulerId } from "../settings/resolve.ts";

export type SchedulerBody = { input: string; schedule: string; once: boolean };

// 一覧に出す項目。input は私的になりうるので載せない。
export type SchedulerItem = { id: string; schedule: string; once: boolean };

export type SchedulerApi = {
  put(
    id: string,
    body: SchedulerBody,
  ): Promise<{ status: number; detail?: string }>;
  list(page: {
    limit: number;
    offset: number;
  }): Promise<{ status: number; items: SchedulerItem[] }>;
  remove(id: string): Promise<{ status: number }>;
  trigger(id: string): Promise<{ status: number }>;
};

export type SyncResult = {
  registered: number;
  removed: number;
  errors: string[];
};

// server が応答しないとき、揃える処理が undici の既定 (300 秒) まで止まらないようにする打ち切り時間。
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const LIST_LIMIT = 100;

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

export function createSchedulerApi(
  api: Api,
  options: { logger: Logger; requestTimeoutMs?: number },
): SchedulerApi {
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const init = () => ({
    init: { signal: AbortSignal.timeout(requestTimeoutMs) },
  });

  return {
    async put(id, body) {
      const res = await api.schedulers[":id"].$put(
        { param: { id }, json: body },
        init(),
      );
      if (res.status === 200 || res.status === 201) {
        return { status: res.status };
      }
      const detail = await readDetail(res);
      return detail === undefined
        ? { status: res.status }
        : { status: res.status, detail };
    },
    async list(page) {
      const res = await api.schedulers.$get(
        {
          query: { limit: String(page.limit), offset: String(page.offset) },
        },
        init(),
      );
      if (res.status !== 200) {
        return { status: res.status, items: [] };
      }
      let body: Awaited<ReturnType<typeof res.json>>;
      try {
        body = await res.json();
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
        // 本文の断片が例外の文に入るのは JSON の構文の例外 (SyntaxError) だけである (一覧の応答は input を含む)。
        // それだけを、DEBUG にだけ載せて文が固定の例外に替える。
        // 打ち切りと通信の失敗はそのまま投げ直す。
        // cause を付けないのは、ロガーが cause を開いて載せるからである。
        options.logger.debug(
          "定期実行の一覧の応答を JSON として読めなかった理由。",
          { err: error },
        );
        throw new Error("定期実行の一覧の応答を JSON として読めなかった。");
      }
      return {
        status: 200,
        items: body.items.map((item) => ({
          id: item.id,
          schedule: item.schedule,
          once: item.once,
        })),
      };
    },
    async remove(id) {
      const res = await api.schedulers[":id"].$delete(
        { param: { id } },
        init(),
      );
      return { status: res.status };
    },
    async trigger(id) {
      const res = await api.schedulers[":id"].trigger.$post(
        { param: { id } },
        init(),
      );
      return { status: res.status };
    },
  };
}

// server の定義を全ページ辿って集める。200 以外のページが出たら、その status で打ち切る。
// 通信の失敗と打ち切り (reject) は捕まえない。
// 件数が limit 未満のページで終える。count が総件数かどうかは型から確定できないので頼らない。
export async function listAllSchedulers(
  api: SchedulerApi,
): Promise<{ status: number; items: SchedulerItem[] }> {
  const items: SchedulerItem[] = [];
  for (let offset = 0; ; offset += LIST_LIMIT) {
    const page = await api.list({ limit: LIST_LIMIT, offset });
    if (page.status !== 200) {
      return { status: page.status, items: [] };
    }
    items.push(...page.items);
    if (page.items.length < LIST_LIMIT) {
      return { status: 200, items };
    }
  }
}

// ファイルの定義を server へ登録し、ファイルに無い定義を server から消す。
// 通信の失敗と打ち切り (reject) は捕まえない。登録や一覧の途中で起きれば、削除は 1 件も行わない。
export async function syncSchedulers(options: {
  api: SchedulerApi;
  idPrefix: string;
  definitions: ReadonlyMap<string, SchedulerDefinition>;
}): Promise<SyncResult> {
  const { api, idPrefix, definitions } = options;
  const result: SyncResult = { registered: 0, removed: 0, errors: [] };

  for (const [name, definition] of definitions) {
    const res = await api.put(schedulerId(idPrefix, name), {
      input: definition.body,
      schedule: definition.schedule,
      once: definition.once,
    });
    if (res.status === 200 || res.status === 201) {
      result.registered += 1;
      continue;
    }
    const detail = res.detail ?? "";
    result.errors.push(
      `${definition.path}: server が定義を受け付けなかった (status ${res.status})。${detail}`,
    );
  }

  const listed = await listAllSchedulers(api);
  if (listed.status !== 200) {
    result.errors.push(
      `定期実行の一覧を取得できなかった (status ${listed.status})。削除は行わなかった。`,
    );
    return result;
  }
  const ids = listed.items.map((item) => item.id);

  // 別の client の定義 (接頭辞が違う) には触らない。"d:" は "dev:x" に前方一致しない。
  const owned = `${idPrefix}:`;
  for (const id of ids) {
    if (!id.startsWith(owned) || definitions.has(id.slice(owned.length))) {
      continue;
    }
    const res = await api.remove(id);
    if (res.status === 204) {
      result.removed += 1;
    } else if (res.status !== 404) {
      result.errors.push(`${id}: 定義を消せなかった (status ${res.status})。`);
    }
  }

  return result;
}
