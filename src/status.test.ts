import { expect, test } from "bun:test";
import type { ConversationSettings, Settings } from "./settings/load.ts";
import type { Place } from "./settings/resolve.ts";
import { conversationStatus } from "./status.ts";

type Own = Partial<ConversationSettings>;

function conversations(
  channels: Record<string, Own> = {},
  threads: Record<string, Own> = {},
  general: Own = {},
  vc: Own | null = null,
): Settings["conversations"] {
  const own = (values: Own): ConversationSettings => ({
    path: "/config/x.md",
    body: "",
    ...values,
  });
  return {
    general: {
      ...own({ path: "/config/conversations/general.md" }),
      model: "m-general",
      effort: "e-general",
      ...general,
    } as Settings["conversations"]["general"],
    channels: new Map(Object.entries(channels).map(([k, v]) => [k, own(v)])),
    threads: new Map(Object.entries(threads).map(([k, v]) => [k, own(v)])),
    vc: vc === null ? null : own(vc),
  };
}

function fakeState(
  options: {
    busy?: string[];
    approvals?: string[];
    questions?: string[];
  } = {},
) {
  return {
    isBusy: (id: string) => (options.busy ?? []).includes(id),
    pendingApprovals: () =>
      (options.approvals ?? []).map((id) => ({ conversation: { id } })) as any,
    pendingQuestions: () =>
      (options.questions ?? []).map((id) => ({ conversation: { id } })) as any,
  };
}

function status(
  options: {
    state?: ReturnType<typeof fakeState>;
    conversations?: Settings["conversations"];
    restartRequired?: boolean;
    place?: Place;
  } = {},
) {
  return conversationStatus(
    {
      idPrefix: "p",
      configDir: "/config",
      conversations: options.conversations ?? conversations(),
      state: options.state ?? fakeState(),
      restartRequired: options.restartRequired ?? false,
    },
    options.place ?? { kind: "channel", channelId: "c1", voice: false },
  );
}

test("何も無ければ idle である", () => {
  const result = status();

  expect(result.state).toBe("idle");
  expect(result.approvalCount).toBe(0);
  expect(result.questionCount).toBe(0);
});

test("isBusy が真で承認も質問も無ければ running である", () => {
  expect(status({ state: fakeState({ busy: ["p:c1"] }) }).state).toBe(
    "running",
  );
});

test("その会話の承認が 1 件あれば waiting である", () => {
  const result = status({ state: fakeState({ approvals: ["p:c1"] }) });

  expect(result.state).toBe("waiting");
  expect(result.approvalCount).toBe(1);
});

test("その会話の質問が 1 件あれば waiting である", () => {
  const result = status({ state: fakeState({ questions: ["p:c1"] }) });

  expect(result.state).toBe("waiting");
  expect(result.questionCount).toBe(1);
});

test("承認があり isBusy も真なら waiting である", () => {
  const result = status({
    state: fakeState({ busy: ["p:c1"], approvals: ["p:c1"] }),
  });

  expect(result.state).toBe("waiting");
});

test("ほかの会話の承認・質問・実行は数えない", () => {
  const result = status({
    state: fakeState({
      busy: ["p:c2"],
      approvals: ["p:c2", "p:c1", "p:c1"],
      questions: ["p:c2", "p:c1"],
    }),
  });

  expect(result.approvalCount).toBe(2);
  expect(result.questionCount).toBe(1);
  expect(
    status({
      state: fakeState({
        busy: ["p:c2"],
        approvals: ["p:c2"],
        questions: ["p:c2"],
      }),
    }).state,
  ).toBe("idle");
});

test("model・effort・trigger は個別の定義が general を上書きした値になる", () => {
  const result = status({
    conversations: conversations(
      { c1: { model: "m-c1", trigger: "all" } },
      {},
      { trigger: "mention" },
    ),
  });

  expect(result.model).toBe("m-c1");
  expect(result.effort).toBe("e-general");
  expect(result.trigger).toBe("all");
});

test("個別の定義が無い channel のファイルは general だけである", () => {
  expect(status().files).toStrictEqual(["conversations/general.md"]);
});

test("個別の定義がある channel のファイルは general、個別の順である", () => {
  const result = status({
    conversations: conversations({
      c1: { path: "/config/conversations/c1.md" },
    }),
  });

  expect(result.files).toStrictEqual([
    "conversations/general.md",
    "conversations/c1.md",
  ]);
});

test("thread は親 channel の thread 用の定義を引く", () => {
  const result = status({
    conversations: conversations(
      { p1: { path: "/config/conversations/p1.md" } },
      { p1: { path: "/config/conversations/p1.thread.md" } },
    ),
    place: { kind: "thread", threadId: "t1", parentId: "p1" },
  });

  expect(result.files).toStrictEqual([
    "conversations/general.md",
    "conversations/p1.thread.md",
  ]);
});

test("parentId が null の thread のファイルは general だけである", () => {
  const result = status({
    conversations: conversations(
      {},
      { p1: { path: "/config/conversations/p1.thread.md" } },
    ),
    place: { kind: "thread", threadId: "t1", parentId: null },
  });

  expect(result.files).toStrictEqual(["conversations/general.md"]);
});

test("conversationId は channel なら channelId、thread なら threadId を使う", () => {
  expect(status().conversationId).toBe("p:c1");
  expect(
    status({ place: { kind: "thread", threadId: "t1", parentId: "p1" } })
      .conversationId,
  ).toBe("p:t1");
});

test("restartRequired は渡した値のまま返る", () => {
  expect(status({ restartRequired: true }).restartRequired).toBe(true);
  expect(status({ restartRequired: false }).restartRequired).toBe(false);
});

test("permissionMode は general の値が出て、個別ファイルが上書きする", () => {
  const c = conversations(
    { c2: { permissionMode: "plan" } },
    {},
    {
      permissionMode: "acceptEdits",
    },
  );

  expect(status({ conversations: c }).permissionMode).toBe("acceptEdits");
  expect(
    status({
      conversations: c,
      place: { kind: "channel", channelId: "c2", voice: false },
    }).permissionMode,
  ).toBe("plan");
});

test("permissionMode がどこにも無ければキーが無い", () => {
  expect("permissionMode" in status()).toBe(false);
});

test("VC の files は general、vc、個別の順で、VC でなければ vc を含まない", () => {
  const c = conversations(
    { c1: { path: "/config/conversations/own.c1.md" } },
    {},
    {},
    { path: "/config/conversations/vc.md" },
  );

  expect(
    status({
      conversations: c,
      place: { kind: "channel", channelId: "c1", voice: true },
    }).files,
  ).toStrictEqual([
    "conversations/general.md",
    "conversations/vc.md",
    "conversations/own.c1.md",
  ]);
  expect(status({ conversations: c }).files).toStrictEqual([
    "conversations/general.md",
    "conversations/own.c1.md",
  ]);
});
