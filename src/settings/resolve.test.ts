import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationSettings, Settings } from "./load.ts";
import {
  conversationId,
  placeOf,
  resolveConversation,
  schedulerId,
  usesTriggerAll,
} from "./resolve.ts";

type Own = Partial<Omit<ConversationSettings, "path">>;

function own(values: Own = {}): ConversationSettings {
  return { path: "/x.md", body: "", ...values };
}

function conversations(
  general: Own & { model?: string; effort?: string } = {},
  channels: Record<string, Own> = {},
  threads: Record<string, Own> = {},
): Settings["conversations"] {
  return {
    general: {
      ...own(general),
      model: "m-general",
      effort: "e-general",
      ...general,
    } as Settings["conversations"]["general"],
    channels: new Map(Object.entries(channels).map(([k, v]) => [k, own(v)])),
    threads: new Map(Object.entries(threads).map(([k, v]) => [k, own(v)])),
  };
}

test("channel は <channelId>.md を使う", () => {
  const c = conversations({}, { c1: { model: "m-c1" } });

  const resolved = resolveConversation(c, { kind: "channel", channelId: "c1" });

  assert.equal(resolved.model, "m-c1");
  assert.equal(resolved.effort, "e-general");
});

test("thread は <親>.thread.md を使い、<channelId>.md を使わない", () => {
  const c = conversations(
    {},
    { p1: { model: "m-channel" } },
    { p1: { model: "m-thread" } },
  );

  const resolved = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });

  assert.equal(resolved.model, "m-thread");
});

test("thread は thread 用の個別ファイルが無ければ channel のファイルを使わず general だけになる", () => {
  const c = conversations({}, { p1: { model: "m-channel" } });

  const resolved = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });

  assert.equal(resolved.model, "m-general");
});

test("parentId が null の thread は general だけになる", () => {
  const c = conversations({}, {}, { p1: { model: "m-thread" } });

  const resolved = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });

  assert.equal(resolved.model, "m-general");
});

test("個別ファイルが無い場所は general だけになる", () => {
  const c = conversations();

  assert.deepEqual(
    resolveConversation(c, { kind: "channel", channelId: "none" }),
    {
      model: "m-general",
      effort: "e-general",
      trigger: "mention",
      mention: true,
      source: "general",
    },
  );
});

test("個別ファイルの値はキーごとに general を上書きする", () => {
  const c = conversations(
    { trigger: "all" },
    { c1: { effort: "e-c1", trigger: "mention" } },
  );

  assert.deepEqual(
    resolveConversation(c, { kind: "channel", channelId: "c1" }),
    {
      model: "m-general",
      effort: "e-c1",
      trigger: "mention",
      mention: true,
      source: "individual",
    },
  );
  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c2" }).trigger,
    "all",
  );
});

test("trigger がどちらにも無ければ mention になる", () => {
  const c = conversations({}, { c1: {} });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).trigger,
    "mention",
  );
});

test("systemPrompt は general と個別ファイルの本文を空行でつなぐ", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C" } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).systemPrompt,
    "G\n\nC",
  );
});

test("systemPrompt は片方の本文が空ならもう片方だけになる", () => {
  const c = conversations({ body: "" }, { c1: { body: "C" } }, {});

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).systemPrompt,
    "C",
  );
  assert.equal(
    resolveConversation(conversations({ body: "G" }), {
      kind: "channel",
      channelId: "c2",
    }).systemPrompt,
    "G",
  );
});

test("systemPrompt は両方空ならキーごと省く", () => {
  const resolved = resolveConversation(conversations(), {
    kind: "channel",
    channelId: "c1",
  });

  assert.equal("systemPrompt" in resolved, false);
});

test("general: false なら systemPrompt は個別ファイルの本文だけになる", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C", general: false } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).systemPrompt,
    "C",
  );
});

test("general: false で個別ファイルの本文が空なら systemPrompt をキーごと省く", () => {
  const c = conversations({ body: "G" }, { c1: { general: false } });

  const resolved = resolveConversation(c, { kind: "channel", channelId: "c1" });

  assert.equal("systemPrompt" in resolved, false);
});

test("general: false でも model などは general から継承する", () => {
  const c = conversations(
    { body: "G", trigger: "all", mention: false, permissionMode: "plan" },
    { c1: { general: false } },
  );

  const resolved = resolveConversation(c, { kind: "channel", channelId: "c1" });

  assert.equal(resolved.model, "m-general");
  assert.equal(resolved.effort, "e-general");
  assert.equal(resolved.trigger, "all");
  assert.equal(resolved.mention, false);
  assert.equal(resolved.permissionMode, "plan");
});

test("usesTriggerAll: general・channels・threads のどれかが all なら真", () => {
  assert.equal(usesTriggerAll(conversations()), false);
  assert.equal(usesTriggerAll(conversations({ trigger: "mention" })), false);
  assert.equal(usesTriggerAll(conversations({ trigger: "all" })), true);
  assert.equal(
    usesTriggerAll(conversations({}, { c1: { trigger: "all" } })),
    true,
  );
  assert.equal(
    usesTriggerAll(conversations({}, {}, { p1: { trigger: "all" } })),
    true,
  );
});

test("source: 個別ファイルが在る channel と thread は individual、無い場合は general", () => {
  const c = conversations({}, { c1: {} }, { p1: {} });

  const source = (place: Parameters<typeof resolveConversation>[1]) =>
    resolveConversation(c, place).source;

  assert.equal(source({ kind: "channel", channelId: "c1" }), "individual");
  assert.equal(source({ kind: "channel", channelId: "none" }), "general");
  assert.equal(
    source({ kind: "thread", threadId: "t1", parentId: "p1" }),
    "individual",
  );
  assert.equal(
    source({ kind: "thread", threadId: "t1", parentId: null }),
    "general",
  );
  // thread に channel 用のファイル (c1) しか無い場合。
  assert.equal(
    source({ kind: "thread", threadId: "t1", parentId: "c1" }),
    "general",
  );
});

test("placeOf: thread でなければ channel、thread なら親付きの thread", () => {
  assert.deepEqual(placeOf("c1", { isThread: () => false }), {
    kind: "channel",
    channelId: "c1",
  });
  assert.deepEqual(placeOf("t1", { isThread: () => true, parentId: "p1" }), {
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });
});

test("placeOf: 親が null の thread は parentId が null、parentId が無くても null", () => {
  assert.deepEqual(placeOf("t1", { isThread: () => true, parentId: null }), {
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });
  assert.deepEqual(placeOf("t1", { isThread: () => true }), {
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });
});

test("placeOf: channel が null・undefined なら channel として扱う", () => {
  const expected = { kind: "channel", channelId: "c1" };
  assert.deepEqual(placeOf("c1", null), expected);
  assert.deepEqual(placeOf("c1", undefined), expected);
});

test("conversationId: channel は channelId、thread は threadId を使う", () => {
  assert.equal(
    conversationId("d", { kind: "channel", channelId: "c1" }),
    "d:c1",
  );
  assert.equal(
    conversationId("d", { kind: "thread", threadId: "t1", parentId: "p1" }),
    "d:t1",
  );
});

test("schedulerId: 接頭辞と名前を : でつなぐ", () => {
  assert.equal(schedulerId("d", "daily"), "d:daily");
});

test("mention がどちらにも無ければ true になる", () => {
  const c = conversations({}, { c1: {} });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).mention,
    true,
  );
});

test("mention は general の値を使い、個別ファイルが上書きする", () => {
  const c = conversations({ mention: false }, { c1: { mention: true } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1" }).mention,
    true,
  );
  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c2" }).mention,
    false,
  );
});

test("permissionMode は general の値が出て、個別ファイルが上書きし、どこにも無ければキーが無い", () => {
  const place = { kind: "channel", channelId: "c1" } as const;

  const fromGeneral = resolveConversation(
    conversations({ permissionMode: "acceptEdits" }),
    place,
  );
  const overridden = resolveConversation(
    conversations(
      { permissionMode: "acceptEdits" },
      { c1: { permissionMode: "plan" } },
    ),
    place,
  );
  const none = resolveConversation(conversations(), place);

  assert.equal(fromGeneral.permissionMode, "acceptEdits");
  assert.equal(overridden.permissionMode, "plan");
  assert.equal("permissionMode" in none, false);
});
