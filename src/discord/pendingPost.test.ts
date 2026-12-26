import { expect, mock, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { collectingLogger } from "../testing/logs.ts";
import type { Question } from "../server/state.ts";
import { createPendingTable } from "./pending.ts";
import type { OkChannel, Poster } from "./post.ts";
import {
  createRewriter,
  ephemeral,
  handleStale,
  isStaleEntry,
  reportAnswer,
} from "./pendingPost.ts";
import { flush } from "../testing/flush.ts";

const { logger } = collectingLogger();

const question = { id: "q1" } as unknown as Question;

// 積んだ順に 1 件ずつ走る poster。
function setup(closedLimit?: number) {
  let runs = 0;
  const edits: { messageId: string; content: string; components: unknown[] }[] =
    [];
  let chain: Promise<unknown> = Promise.resolve();
  const poster: Pick<Poster, "run"> = {
    run: (_conversationId, _channelId, task) => {
      runs += 1;
      const result = chain.then(async () => {
        await task({
          edit: async (
            messageId: string,
            message: { content: string; components: unknown[] },
          ) => {
            edits.push({ messageId, ...message });
          },
        } as unknown as OkChannel);
        return true;
      });
      chain = result;
      return result;
    },
  };
  let serial = 0;
  const table = createPendingTable({ randomKey: () => `k${++serial}` });
  const key = table.add({
    kind: "question",
    question,
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  table.setMessageId(key, "m1");
  const rewriter = createRewriter<{ kind: "done" }>({
    poster,
    table,
    logger,
    closedLimit,
    render: (_entry, outcome) => outcome.kind,
  });
  return { edits, table, rewriter, key, runs: () => runs };
}

test("settle は結果の表示に書き換えて項目を消す", async () => {
  const s = setup();
  s.rewriter.settle(s.key, { kind: "done" });
  await flush();
  expect(s.edits).toStrictEqual([
    { messageId: "m1", content: "done", components: [] },
  ]);
  expect(s.table.get(s.key)).toBe(undefined);
});

test("invalidate は無効に書き換えるが項目は残す", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  await flush();
  expect(s.edits[0]?.content).toBe("invalid");
  expect(s.table.get(s.key) !== undefined).toBe(true);
});

test("invalidate の後に settle が届くと結果で上書きして項目を消す", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  await flush();
  s.rewriter.settle(s.key, { kind: "done" });
  await flush();
  expect(s.edits.map((e) => e.content)).toStrictEqual(["invalid", "done"]);
  expect(s.table.get(s.key)).toBe(undefined);
});

test("settle を受けた後に積まれた invalidate は結果を潰さない", async () => {
  const s = setup();
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  await flush();
  expect(s.edits.map((e) => e.content)).toStrictEqual(["done"]);
  expect(s.table.get(s.key)).toBe(undefined);
});

test("積んだ後で settle が入ると、先に積んだ invalidate は実行時に何もしない", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  s.rewriter.settle(s.key, { kind: "done" });
  await flush();
  expect(s.edits.map((e) => e.content)).toStrictEqual(["done"]);
});

test("settle を受けた鍵への invalidate は書き換えを積まない", async () => {
  const s = setup();
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  expect(s.runs()).toBe(1);
  await flush();
  expect(s.runs()).toBe(1);
});

test("投稿のメッセージ ID が無い項目は、書き換えずに項目だけ消す", async () => {
  const s = setup();
  const key = s.table.add({
    kind: "question",
    question,
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  expect(s.table.get(key)?.messageId).toBe(undefined);
  s.rewriter.settle(key, { kind: "done" });
  await flush();
  expect(s.edits).toStrictEqual([]);
  expect(s.table.get(key)).toBe(undefined);
});

test("項目が無ければ何もしない", async () => {
  const s = setup();
  s.table.delete(s.key);
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  await flush();
  expect(s.edits).toStrictEqual([]);
});

function component(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const record = (name: string) =>
    mock(async (_options?: unknown) => {
      calls.push(name);
    });
  const interaction: any = {
    message: { id: "m1", components: [{}], content: "本文" },
    isModalSubmit: () => false,
    update: record("update"),
    reply: record("reply"),
    followUp: record("followUp"),
    ...overrides,
  };
  return { interaction, calls };
}

test("isStaleEntry: 項目なし・種別違い・メッセージ ID 違いは古い", () => {
  const table = createPendingTable();
  const key = table.add({
    kind: "question",
    question,
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  table.setMessageId(key, "m1");
  const entry = table.get(key);
  const { interaction } = component();
  expect(isStaleEntry(undefined, "question", interaction)).toBe(true);
  expect(isStaleEntry(entry, "approval", interaction)).toBe(true);
  expect(isStaleEntry(entry, "question", interaction)).toBe(false);
  const other = component({ message: { id: "x", components: [{}] } });
  expect(isStaleEntry(entry, "question", other.interaction)).toBe(true);
});

test("isStaleEntry: modal は投稿から開かれた場合だけ ID を照合する", () => {
  const table = createPendingTable();
  const key = table.add({
    kind: "question",
    question,
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  table.setMessageId(key, "m1");
  const entry = table.get(key);
  const modal = (fromMessage: boolean, id: string) =>
    component({
      isModalSubmit: () => true,
      isFromMessage: () => fromMessage,
      message: { id, components: [{}] },
    }).interaction;
  expect(isStaleEntry(entry, "question", modal(true, "x"))).toBe(true);
  expect(isStaleEntry(entry, "question", modal(true, "m1"))).toBe(false);
  expect(isStaleEntry(entry, "question", modal(false, "x"))).toBe(false);
});

test("handleStale: 部品を外して無効にし、ephemeral で伝える", async () => {
  const { interaction, calls } = component();
  await handleStale(interaction, logger);
  expect(calls).toStrictEqual(["update", "followUp"]);
  expect(interaction.update.mock.calls[0][0]).toStrictEqual({
    content: "本文\n\nこの投稿は無効になった。",
    components: [],
  });
});

test("handleStale: 部品の無い投稿は書き換えず reply だけ", async () => {
  const { interaction, calls } = component({
    message: { id: "m1", components: [], content: "本文" },
  });
  await handleStale(interaction, logger);
  expect(calls).toStrictEqual(["reply"]);
});

test("reportAnswer: 204 は何も出さず、404 は知らせて onNotFound を呼ぶ", async () => {
  const base = {
    logger,
    label: "質問",
    fields: { "todaimori.question.id": "q1" },
  };
  const ok = component();
  const never = mock();
  await reportAnswer(ok.interaction, async () => ({ status: 204 }), {
    ...base,
    onNotFound: never,
  });
  expect(ok.calls).toStrictEqual([]);
  expect(never.mock.calls.length).toBe(0);

  const gone = component();
  const notFound = mock();
  await reportAnswer(gone.interaction, async () => ({ status: 404 }), {
    ...base,
    onNotFound: notFound,
  });
  expect(gone.calls).toStrictEqual(["followUp"]);
  expect(notFound.mock.calls.length).toBe(1);
});

test("reportAnswer: 400 と通信の失敗は文を変えて知らせ、onNotFound を呼ばない", async () => {
  const base = {
    logger,
    label: "質問",
    fields: {},
    onNotFound: () => {
      throw new Error("呼ばない");
    },
  };
  const bad = component();
  await reportAnswer(bad.interaction, async () => ({ status: 400 }), base);
  expect(bad.interaction.followUp.mock.calls[0][0]).toStrictEqual(
    ephemeral("送れなかった。"),
  );
  const down = component();
  await reportAnswer(
    down.interaction,
    async () => {
      throw new Error("down");
    },
    base,
  );
  expect(down.interaction.followUp.mock.calls[0][0]).toStrictEqual({
    content: "送れなかった。もう一度押す。",
    flags: MessageFlags.Ephemeral,
  });
});

test("isClosed: settle を受けた鍵は書き換えの完了前から閉じている", async () => {
  const s = setup();
  expect(s.rewriter.isClosed(s.key)).toBe(false);
  s.rewriter.settle(s.key, { kind: "done" });
  expect(s.rewriter.isClosed(s.key)).toBe(true);
  await flush();
  // 項目が消えた後も閉じたまま。
  expect(s.table.get(s.key)).toBe(undefined);
  expect(s.rewriter.isClosed(s.key)).toBe(true);
});

test("isClosed: invalidate を受けた鍵は、積んだ時点から閉じ、項目が残る間は閉じたまま", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  expect(s.rewriter.isClosed(s.key)).toBe(true);
  await flush();
  expect(s.table.get(s.key) !== undefined).toBe(true);
  expect(s.rewriter.isClosed(s.key)).toBe(true);
});

test("isClosed: どちらも受けていない鍵は閉じていない", () => {
  const s = setup();
  expect(s.rewriter.isClosed(s.key)).toBe(false);
  expect(s.rewriter.isClosed("other")).toBe(false);
});

test("isClosed: 上限を超えたら最も古い鍵を捨て、残っている項目も一緒に消す", async () => {
  const s = setup(2);
  const add = () =>
    s.table.add({
      kind: "question",
      question,
      draft: [],
      conversationId: "discord:100",
      channelId: "100",
    });
  const second = add();
  const third = add();
  // 項目を残す invalidate で閉じる。
  s.rewriter.invalidate(s.key);
  s.rewriter.invalidate(second);
  expect(s.rewriter.isClosed(s.key)).toBe(true);
  expect(s.table.get(s.key) !== undefined).toBe(true);
  s.rewriter.invalidate(third);
  expect(s.rewriter.isClosed(s.key)).toBe(false);
  expect(s.table.get(s.key)).toBe(undefined);
  expect(s.rewriter.isClosed(second)).toBe(true);
  expect(s.rewriter.isClosed(third)).toBe(true);
  expect(s.table.get(second) !== undefined).toBe(true);
  await flush();
});
