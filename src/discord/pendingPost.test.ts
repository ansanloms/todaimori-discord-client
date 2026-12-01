import assert from "node:assert/strict";
import { mock, test } from "node:test";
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

const { logger } = collectingLogger();

const question = { id: "q1" } as unknown as Question;

async function flush() {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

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
  assert.deepEqual(s.edits, [
    { messageId: "m1", content: "done", components: [] },
  ]);
  assert.equal(s.table.get(s.key), undefined);
});

test("invalidate は無効に書き換えるが項目は残す", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  await flush();
  assert.equal(s.edits[0]?.content, "invalid");
  assert.ok(s.table.get(s.key) !== undefined);
});

test("invalidate の後に settle が届くと結果で上書きして項目を消す", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  await flush();
  s.rewriter.settle(s.key, { kind: "done" });
  await flush();
  assert.deepEqual(
    s.edits.map((e) => e.content),
    ["invalid", "done"],
  );
  assert.equal(s.table.get(s.key), undefined);
});

test("settle を受けた後に積まれた invalidate は結果を潰さない", async () => {
  const s = setup();
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  await flush();
  assert.deepEqual(
    s.edits.map((e) => e.content),
    ["done"],
  );
  assert.equal(s.table.get(s.key), undefined);
});

test("積んだ後で settle が入ると、先に積んだ invalidate は実行時に何もしない", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  s.rewriter.settle(s.key, { kind: "done" });
  await flush();
  assert.deepEqual(
    s.edits.map((e) => e.content),
    ["done"],
  );
});

test("settle を受けた鍵への invalidate は書き換えを積まない", async () => {
  const s = setup();
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  assert.equal(s.runs(), 1);
  await flush();
  assert.equal(s.runs(), 1);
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
  assert.equal(s.table.get(key)?.messageId, undefined);
  s.rewriter.settle(key, { kind: "done" });
  await flush();
  assert.deepEqual(s.edits, []);
  assert.equal(s.table.get(key), undefined);
});

test("項目が無ければ何もしない", async () => {
  const s = setup();
  s.table.delete(s.key);
  s.rewriter.settle(s.key, { kind: "done" });
  s.rewriter.invalidate(s.key);
  await flush();
  assert.deepEqual(s.edits, []);
});

function component(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const record = (name: string) =>
    mock.fn(async (_options?: unknown) => {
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
  assert.equal(isStaleEntry(undefined, "question", interaction), true);
  assert.equal(isStaleEntry(entry, "approval", interaction), true);
  assert.equal(isStaleEntry(entry, "question", interaction), false);
  const other = component({ message: { id: "x", components: [{}] } });
  assert.equal(isStaleEntry(entry, "question", other.interaction), true);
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
  assert.equal(isStaleEntry(entry, "question", modal(true, "x")), true);
  assert.equal(isStaleEntry(entry, "question", modal(true, "m1")), false);
  assert.equal(isStaleEntry(entry, "question", modal(false, "x")), false);
});

test("handleStale: 部品を外して無効にし、ephemeral で伝える", async () => {
  const { interaction, calls } = component();
  await handleStale(interaction, logger);
  assert.deepEqual(calls, ["update", "followUp"]);
  assert.deepEqual(interaction.update.mock.calls[0].arguments[0], {
    content: "本文\n\nこの投稿は無効になった。",
    components: [],
  });
});

test("handleStale: 部品の無い投稿は書き換えず reply だけ", async () => {
  const { interaction, calls } = component({
    message: { id: "m1", components: [], content: "本文" },
  });
  await handleStale(interaction, logger);
  assert.deepEqual(calls, ["reply"]);
});

test("reportAnswer: 204 は何も出さず、404 は知らせて onNotFound を呼ぶ", async () => {
  const base = {
    logger,
    label: "質問",
    fields: { "todaimori.question.id": "q1" },
  };
  const ok = component();
  const never = mock.fn();
  await reportAnswer(ok.interaction, async () => ({ status: 204 }), {
    ...base,
    onNotFound: never,
  });
  assert.deepEqual(ok.calls, []);
  assert.equal(never.mock.callCount(), 0);

  const gone = component();
  const notFound = mock.fn();
  await reportAnswer(gone.interaction, async () => ({ status: 404 }), {
    ...base,
    onNotFound: notFound,
  });
  assert.deepEqual(gone.calls, ["followUp"]);
  assert.equal(notFound.mock.callCount(), 1);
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
  assert.deepEqual(
    bad.interaction.followUp.mock.calls[0].arguments[0],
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
  assert.deepEqual(down.interaction.followUp.mock.calls[0].arguments[0], {
    content: "送れなかった。もう一度押す。",
    flags: MessageFlags.Ephemeral,
  });
});

test("isClosed: settle を受けた鍵は書き換えの完了前から閉じている", async () => {
  const s = setup();
  assert.equal(s.rewriter.isClosed(s.key), false);
  s.rewriter.settle(s.key, { kind: "done" });
  assert.equal(s.rewriter.isClosed(s.key), true);
  await flush();
  // 項目が消えた後も閉じたまま。
  assert.equal(s.table.get(s.key), undefined);
  assert.equal(s.rewriter.isClosed(s.key), true);
});

test("isClosed: invalidate を受けた鍵は、積んだ時点から閉じ、項目が残る間は閉じたまま", async () => {
  const s = setup();
  s.rewriter.invalidate(s.key);
  assert.equal(s.rewriter.isClosed(s.key), true);
  await flush();
  assert.ok(s.table.get(s.key) !== undefined);
  assert.equal(s.rewriter.isClosed(s.key), true);
});

test("isClosed: どちらも受けていない鍵は閉じていない", () => {
  const s = setup();
  assert.equal(s.rewriter.isClosed(s.key), false);
  assert.equal(s.rewriter.isClosed("other"), false);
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
  assert.equal(s.rewriter.isClosed(s.key), true);
  assert.ok(s.table.get(s.key) !== undefined);
  s.rewriter.invalidate(third);
  assert.equal(s.rewriter.isClosed(s.key), false);
  assert.equal(s.table.get(s.key), undefined);
  assert.equal(s.rewriter.isClosed(second), true);
  assert.equal(s.rewriter.isClosed(third), true);
  assert.ok(s.table.get(second) !== undefined);
  await flush();
});
