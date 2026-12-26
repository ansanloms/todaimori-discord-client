import { expect, test } from "bun:test";
import type { ConversationSettings, Settings } from "./load.ts";
import {
  conversationId,
  GUILD_VOICE,
  placeOf,
  resolveConversation,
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
  };
}

test("channel は <channelId>.md を使う", () => {
  const c = conversations({}, { c1: { model: "m-c1" } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  expect(resolved.model).toBe("m-c1");
  expect(resolved.effort).toBe("e-general");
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

  expect(resolved.model).toBe("m-thread");
});

test("thread は thread 用の個別ファイルが無ければ channel のファイルを使わず general だけになる", () => {
  const c = conversations({}, { p1: { model: "m-channel" } });

  const resolved = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });

  expect(resolved.model).toBe("m-general");
});

test("parentId が null の thread は general だけになる", () => {
  const c = conversations({}, {}, { p1: { model: "m-thread" } });

  const resolved = resolveConversation(c, {
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });

  expect(resolved.model).toBe("m-general");
});

test("個別ファイルが無い場所は general だけになる", () => {
  const c = conversations();

  expect(
    resolveConversation(c, {
      kind: "channel",
      channelId: "none",
      voice: false,
    }),
  ).toStrictEqual({
    model: "m-general",
    effort: "e-general",
    trigger: "mention",
    mention: true,
    source: "general",
  });
});

test("個別ファイルの値はキーごとに general を上書きする", () => {
  const c = conversations(
    { trigger: "all" },
    { c1: { effort: "e-c1", trigger: "mention" } },
  );

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false }),
  ).toStrictEqual({
    model: "m-general",
    effort: "e-c1",
    trigger: "mention",
    mention: true,
    source: "individual",
  });
  expect(
    resolveConversation(c, { kind: "channel", channelId: "c2", voice: false })
      .trigger,
  ).toBe("all");
});

test("trigger がどちらにも無ければ mention になる", () => {
  const c = conversations({}, { c1: {} });

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .trigger,
  ).toBe("mention");
});

test("systemPrompt は general と個別ファイルの本文を空行でつなぐ", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C" } });

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
  ).toBe("G\n\nC");
});

test("systemPrompt は片方の本文が空ならもう片方だけになる", () => {
  const c = conversations({ body: "" }, { c1: { body: "C" } }, {});

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
  ).toBe("C");
  expect(
    resolveConversation(conversations({ body: "G" }), {
      kind: "channel",
      channelId: "c2",
      voice: false,
    }).systemPrompt,
  ).toBe("G");
});

test("systemPrompt は両方空ならキーごと省く", () => {
  const resolved = resolveConversation(conversations(), {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  expect("systemPrompt" in resolved).toBe(false);
});

test("general: false なら systemPrompt は個別ファイルの本文だけになる", () => {
  const c = conversations({ body: "G" }, { c1: { body: "C", general: false } });

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .systemPrompt,
  ).toBe("C");
});

test("general: false で個別ファイルの本文が空なら systemPrompt をキーごと省く", () => {
  const c = conversations({ body: "G" }, { c1: { general: false } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  expect("systemPrompt" in resolved).toBe(false);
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

  expect(resolved.model).toBe("m-general");
  expect(resolved.effort).toBe("e-general");
  expect(resolved.trigger).toBe("all");
  expect(resolved.mention).toBe(false);
  expect(resolved.permissionMode).toBe("plan");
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

  expect(resolved.systemPrompt).toBe("V\n\nO");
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

  expect(voice.systemPrompt).toBe("V");
  expect(text.systemPrompt).toBe("G");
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

  expect(resolved.systemPrompt).toBe("G\n\nV\n\nO");
});

test("usesTriggerAll: general・channels・threads のどれかが all なら真", () => {
  expect(usesTriggerAll(conversations())).toBe(false);
  expect(usesTriggerAll(conversations({ trigger: "mention" }))).toBe(false);
  expect(usesTriggerAll(conversations({ trigger: "all" }))).toBe(true);
  expect(usesTriggerAll(conversations({}, { c1: { trigger: "all" } }))).toBe(
    true,
  );
  expect(
    usesTriggerAll(conversations({}, {}, { p1: { trigger: "all" } })),
  ).toBe(true);
});

test("source: 個別ファイルが在る channel と thread は individual、無い場合は general", () => {
  const c = conversations({}, { c1: {} }, { p1: {} });

  const source = (place: Parameters<typeof resolveConversation>[1]) =>
    resolveConversation(c, place).source;

  expect(source({ kind: "channel", channelId: "c1", voice: false })).toBe(
    "individual",
  );
  expect(source({ kind: "channel", channelId: "none", voice: false })).toBe(
    "general",
  );
  expect(source({ kind: "thread", threadId: "t1", parentId: "p1" })).toBe(
    "individual",
  );
  expect(source({ kind: "thread", threadId: "t1", parentId: null })).toBe(
    "general",
  );
  // thread に channel 用のファイル (c1) しか無い場合。
  expect(source({ kind: "thread", threadId: "t1", parentId: "c1" })).toBe(
    "general",
  );
});

test("placeOf: thread でなければ channel、thread なら親付きの thread", () => {
  expect(placeOf("c1", { isThread: () => false, type: 0 })).toStrictEqual({
    kind: "channel",
    channelId: "c1",
    voice: false,
  });
  expect(
    placeOf("t1", { isThread: () => true, parentId: "p1", type: 0 }),
  ).toStrictEqual({
    kind: "thread",
    threadId: "t1",
    parentId: "p1",
  });
});

test("placeOf: 親が null の thread は parentId が null、parentId が無くても null", () => {
  expect(
    placeOf("t1", { isThread: () => true, parentId: null, type: 0 }),
  ).toStrictEqual({
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });
  expect(placeOf("t1", { isThread: () => true, type: 0 })).toStrictEqual({
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });
});

test("placeOf: channel が null・undefined なら channel として扱う", () => {
  const expected: ReturnType<typeof placeOf> = {
    kind: "channel",
    channelId: "c1",
    voice: false,
  };
  expect(placeOf("c1", null)).toStrictEqual(expected);
  expect(placeOf("c1", undefined)).toStrictEqual(expected);
});

test("conversationId: channel は channelId、thread は threadId を使う", () => {
  expect(
    conversationId("d", { kind: "channel", channelId: "c1", voice: false }),
  ).toBe("d:c1");
  expect(
    conversationId("d", { kind: "thread", threadId: "t1", parentId: "p1" }),
  ).toBe("d:t1");
});

test("schedulerId: 接頭辞と名前を : でつなぐ", () => {
  expect(schedulerId("d", "daily")).toBe("d:daily");
});

test("mention がどちらにも無ければ true になる", () => {
  const c = conversations({}, { c1: {} });

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .mention,
  ).toBe(true);
});

test("mention は general のユーザ ID を使い、個別ファイルの false と別のユーザ ID が上書きする", () => {
  const c = conversations(
    { mention: "111" },
    { c1: { mention: false }, c2: { mention: "222" } },
  );
  const resolve = (channelId: string) =>
    resolveConversation(c, { kind: "channel", channelId, voice: false })
      .mention;

  expect(resolve("c1")).toBe(false);
  expect(resolve("c2")).toBe("222");
  expect(resolve("c3")).toBe("111");
});

test("mention は general の値を使い、個別ファイルが上書きする", () => {
  const c = conversations({ mention: false }, { c1: { mention: true } });

  expect(
    resolveConversation(c, { kind: "channel", channelId: "c1", voice: false })
      .mention,
  ).toBe(true);
  expect(
    resolveConversation(c, { kind: "channel", channelId: "c2", voice: false })
      .mention,
  ).toBe(false);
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

  expect(fromGeneral.permissionMode).toBe("acceptEdits");
  expect(overridden.permissionMode).toBe("plan");
  expect("permissionMode" in none).toBe(false);
});

test("placeOf: GuildVoice だけが voice になる", () => {
  const place = (type: number) =>
    placeOf("c1", { isThread: () => false, type });
  expect((place(GUILD_VOICE) as { voice: boolean }).voice).toBe(true);
  expect((place(0) as { voice: boolean }).voice).toBe(false);
  expect(placeOf("t1", { isThread: () => true, type: GUILD_VOICE }).kind).toBe(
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

  expect(resolved.model).toBe("m-vc");
  expect(resolved.effort).toBe("e-own");
  expect(resolved.mention).toBe(false);
  expect(resolved.systemPrompt).toBe("G\n\nV\n\nO");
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

  expect(channel.model).toBe("m-general");
  expect(channel.systemPrompt).toBe("G");
  expect(thread.model).toBe("m-general");
  expect(thread.systemPrompt).toBe("G");
});

test("vc.md が無い VC は general と個別だけで決まる", () => {
  const c = conversations({ body: "G" }, { v1: { body: "O" } });

  const resolved = resolveConversation(c, {
    kind: "channel",
    channelId: "v1",
    voice: true,
  });

  expect(resolved.model).toBe("m-general");
  expect(resolved.systemPrompt).toBe("G\n\nO");
});

test("usesTriggerAll: vc が all でも真", () => {
  expect(usesTriggerAll(conversations({}, {}, {}, { trigger: "all" }))).toBe(
    true,
  );
  expect(
    usesTriggerAll(conversations({}, {}, {}, { trigger: "mention" })),
  ).toBe(false);
});

test("resolveVoice: 何も書いていなければ既定になる", () => {
  expect(resolveVoice(conversations(), "v1")).toStrictEqual({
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

  expect(resolveVoice(c, "v1")).toStrictEqual({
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
  expect(other.autoJoin).toBe(true);
  expect(other.stt.language).toBe("ko");
  expect(other.voicevox.speedScale).toBe(1.2);
});

test("resolveVoice: boilerplates は連結せず一覧ごと置き換える", () => {
  const c = conversations(
    {},
    { v1: { stt: { boilerplates: ["個別"] } } },
    {},
    { stt: { boilerplates: ["vc"] } },
  );

  expect(resolveVoice(c, "v1").stt.boilerplates).toStrictEqual(["個別"]);
  expect(resolveVoice(c, "v2").stt.boilerplates).toStrictEqual(["vc"]);
});

test("resolveVoice: autoJoin は VC ごとに決まる", () => {
  const c = conversations({}, { v1: { autoJoin: true } }, {}, null);

  expect(resolveVoice(c, "v1").autoJoin).toBe(true);
  expect(resolveVoice(c, "v2").autoJoin).toBe(false);
});
