import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationSettings, Settings } from "./load.ts";
import {
  conversationId,
  GUILD_VOICE,
  placeOf,
  resolveConversation,
  resolveExternal,
  resolveVoice,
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
  vc: Own | null = null,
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
    vc: vc === null ? null : own(vc),
    externals: new Map(),
  };
}

test("channel は <channelId>.md を使う", () => {
  const c = conversations({}, { c1: { model: "m-c1" } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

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
    resolveConversation(c, {
      kind: "channel",
      channelId: "none",
      voice: false,
    }),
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
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false }),
    {
      model: "m-general",
      effort: "e-c1",
      trigger: "mention",
      mention: true,
      source: "individual",
    },
  );
  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c2", voice: false })
      .trigger,
    "all",
  );
});

test("trigger がどちらにも無ければ mention になる", () => {
  const c = conversations({}, { c1: {} });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .trigger,
    "mention",
  );
});

test("systemPrompt は general と個別ファイルの本文を空行でつなぐ", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C" } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
    "G\n\nC",
  );
});

test("systemPrompt は片方の本文が空ならもう片方だけになる", () => {
  const c = conversations({ body: "" }, { c1: { body: "C" } }, {});

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
    "C",
  );
  assert.equal(
    resolveConversation(conversations({ body: "G" }), {
      kind: "channel",
      channelId: "c2",
      voice: false,
    }).systemPrompt,
    "G",
  );
});

test("systemPrompt は両方空ならキーごと省く", () => {
  const resolved = resolveConversation(conversations(), {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal("systemPrompt" in resolved, false);
});

test("general: false なら systemPrompt は個別ファイルの本文だけになる", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C", general: false } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
    "C",
  );
});

test("general: false で個別ファイルの本文が空なら systemPrompt をキーごと省く", () => {
  const c = conversations({ body: "G" }, { c1: { general: false } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal("systemPrompt" in resolved, false);
});

test("general: false でも model などは general から継承する", () => {
  const c = conversations(
    { body: "G", trigger: "all", mention: false, permissionMode: "plan" },
    { c1: { general: false } },
  );

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal(resolved.model, "m-general");
  assert.equal(resolved.effort, "e-general");
  assert.equal(resolved.trigger, "all");
  assert.equal(resolved.mention, false);
  assert.equal(resolved.permissionMode, "plan");
});

test("VC の個別ファイルが general: false なら systemPrompt は vc.md と個別ファイルの本文になる", () => {
  const c = conversations(
    { body: "G" },
    { v1: { body: "O", general: false } },
    {},
    { body: "V" },
  );

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });

  assert.equal(resolved.systemPrompt, "V\n\nO");
});

test("vc.md が general: false なら VC の general の本文が外れ、テキストチャンネルは外れない", () => {
  const c = conversations({ body: "G" }, {}, {}, { body: "V", general: false });

  const voice = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });
  const text = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal(voice.systemPrompt, "V");
  assert.equal(text.systemPrompt, "G");
});

test("vc.md が general: false でも VC の個別ファイルが general: true なら general の本文が戻る", () => {
  const c = conversations(
    { body: "G" },
    { v1: { body: "O", general: true } },
    {},
    { body: "V", general: false },
  );

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });

  assert.equal(resolved.systemPrompt, "G\n\nV\n\nO");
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

  assert.equal(
    source({ kind: "channel", channelId: "c1", voice: false }),
    "individual",
  );
  assert.equal(
    source({ kind: "channel", channelId: "none", voice: false }),
    "general",
  );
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
  assert.deepEqual(placeOf("c1", { isThread: () => false, type: 0 }), {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });
  assert.deepEqual(
    placeOf("t1", { isThread: () => true, parentId: "p1", type: 0 }),
    {
      kind: "thread",
      threadId: "t1",
      parentId: "p1",
    },
  );
});

test("placeOf: 親が null の thread は parentId が null、parentId が無くても null", () => {
  assert.deepEqual(
    placeOf("t1", { isThread: () => true, parentId: null, type: 0 }),
    {
      kind: "thread",
      threadId: "t1",
      parentId: null,
    },
  );
  assert.deepEqual(placeOf("t1", { isThread: () => true, type: 0 }), {
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });
});

test("placeOf: channel が null・undefined なら channel として扱う", () => {
  const expected = { kind: "channel", channelId: "c1", voice: false };
  assert.deepEqual(placeOf("c1", null), expected);
  assert.deepEqual(placeOf("c1", undefined), expected);
});

test("conversationId: channel は channelId、thread は threadId を使う", () => {
  assert.equal(
    conversationId("d", { kind: "channel", channelId: "c1", voice: false }),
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
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .mention,
    true,
  );
});

test("mention は general の値を使い、個別ファイルが上書きする", () => {
  const c = conversations({ mention: false }, { c1: { mention: true } });

  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .mention,
    true,
  );
  assert.equal(
    resolveConversation(c, { kind: "channel", channelId: "c2", voice: false })
      .mention,
    false,
  );
});

test("permissionMode は general の値が出て、個別ファイルが上書きし、どこにも無ければキーが無い", () => {
  const place = { kind: "channel", channelId: "c1", voice: false } as const;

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

test("placeOf: GuildVoice だけが voice になる", () => {
  const place = (type: number) =>
    placeOf("c1", { isThread: () => false, type });
  assert.equal((place(GUILD_VOICE) as { voice: boolean }).voice, true);
  assert.equal((place(0) as { voice: boolean }).voice, false);
  assert.equal(
    placeOf("t1", { isThread: () => true, type: GUILD_VOICE }).kind,
    "thread",
  );
});

test("VC は general、vc、個別の順に重ね、frontmatter は後ろが勝つ", () => {
  const c = conversations(
    { model: "m-g", effort: "e-g", body: "G", mention: true },
    { v1: { effort: "e-own", body: "O" } },
    {},
    { model: "m-vc", effort: "e-vc", mention: false, body: "V" },
  );

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });

  assert.equal(resolved.model, "m-vc");
  assert.equal(resolved.effort, "e-own");
  assert.equal(resolved.mention, false);
  assert.equal(resolved.systemPrompt, "G\n\nV\n\nO");
});

test("vc.md は VC でない channel と thread には効かない", () => {
  const c = conversations(
    { body: "G" },
    {},
    { p1: {} },
    { model: "m-vc", body: "V" },
  );

  const channel = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });
  const thread = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });

  assert.equal(channel.model, "m-general");
  assert.equal(channel.systemPrompt, "G");
  assert.equal(thread.model, "m-general");
  assert.equal(thread.systemPrompt, "G");
});

test("vc.md が無い VC は general と個別だけで決まる", () => {
  const c = conversations({ body: "G" }, { v1: { body: "O" } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });

  assert.equal(resolved.model, "m-general");
  assert.equal(resolved.systemPrompt, "G\n\nO");
});

test("usesTriggerAll: vc が all でも真", () => {
  assert.equal(
    usesTriggerAll(conversations({}, {}, {}, { trigger: "all" })),
    true,
  );
  assert.equal(
    usesTriggerAll(conversations({}, {}, {}, { trigger: "mention" })),
    false,
  );
});

test("resolveVoice: 何も書いていなければ既定になる", () => {
  assert.deepEqual(resolveVoice(conversations(), "v1"), {
    autoJoin: false,
    stt: { language: "ja", segmentOverrunSec: 1, boilerplates: [] },
    voicevox: {
      speaker: 3,
      speedScale: null,
      pitchScale: null,
      intonationScale: null,
    },
    chat: { transcript: true, response: true },
  });
});

test("resolveVoice: 個別 → vc → 既定の順に、項目単位で引く", () => {
  const c = conversations(
    {},
    {
      v1: {
        autoJoin: false,
        stt: { language: "en" },
        voicevox: { speedScale: 1.5 },
        chat: { response: false },
      },
    },
    {},
    {
      autoJoin: true,
      stt: { language: "ko", segmentOverrunSec: 2 },
      voicevox: { speaker: 8, speedScale: 1.2, pitchScale: 0.1 },
      chat: { transcript: false, response: true },
    },
  );

  assert.deepEqual(resolveVoice(c, "v1"), {
    autoJoin: false,
    stt: { language: "en", segmentOverrunSec: 2, boilerplates: [] },
    voicevox: {
      speaker: 8,
      speedScale: 1.5,
      pitchScale: 0.1,
      intonationScale: null,
    },
    chat: { transcript: false, response: false },
  });
  // 個別ファイルが無い VC は vc.md と既定だけ。
  const other = resolveVoice(c, "v2");
  assert.equal(other.autoJoin, true);
  assert.equal(other.stt.language, "ko");
  assert.equal(other.voicevox.speedScale, 1.2);
});

test("resolveVoice: boilerplates は連結せず一覧ごと置き換える", () => {
  const c = conversations(
    {},
    { v1: { stt: { boilerplates: ["個別"] } } },
    {},
    { stt: { boilerplates: ["vc"] } },
  );

  assert.deepEqual(resolveVoice(c, "v1").stt.boilerplates, ["個別"]);
  assert.deepEqual(resolveVoice(c, "v2").stt.boilerplates, ["vc"]);
});

test("resolveVoice: autoJoin は VC ごとに決まる", () => {
  const c = conversations({}, { v1: { autoJoin: true } }, {}, null);

  assert.equal(resolveVoice(c, "v1").autoJoin, true);
  assert.equal(resolveVoice(c, "v2").autoJoin, false);
});

test("resolveExternal は general と自身を合わせ、trigger と mention を返さない", () => {
  const c = conversations({
    model: "m-general",
    permissionMode: "plan",
    trigger: "all",
    body: "共通",
  });

  const resolved = resolveExternal(c, {
    ...own({ effort: "e-ext", body: "個別" }),
    id: "ext",
  });

  assert.deepEqual(resolved, {
    model: "m-general",
    effort: "e-ext",
    permissionMode: "plan",
    systemPrompt: "共通\n\n個別",
  });
});

test("resolveExternal は general: false で general の本文を外し、値は引き継ぐ", () => {
  const c = conversations({
    model: "m-general",
    permissionMode: "plan",
    body: "共通",
  });

  const resolved = resolveExternal(c, {
    ...own({ effort: "e-ext", body: "個別", general: false }),
    id: "ext",
  });

  assert.deepEqual(resolved, {
    model: "m-general",
    effort: "e-ext",
    permissionMode: "plan",
    systemPrompt: "個別",
  });
});
