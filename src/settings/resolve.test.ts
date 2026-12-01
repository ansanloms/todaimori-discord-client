import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationSettings, Settings } from "./load.ts";
import { resolveConversation, usesTriggerAll } from "./resolve.ts";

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
    { model: "m-general", effort: "e-general", trigger: "mention" },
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
