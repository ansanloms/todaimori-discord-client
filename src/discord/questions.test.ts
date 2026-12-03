import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { MessageFlags } from "discord.js";
import type { ServerEvent } from "../server/events.ts";
import { collectingLogger } from "../testing/logs.ts";
import type { QuestionAnswer } from "../server/answers.ts";
import type { Question } from "../server/state.ts";
import { createPendingTable } from "./pending.ts";
import { createPoster } from "./post.ts";
import type { ComponentMessage } from "./post.ts";
import { createQuestions } from "./questions.ts";
import { STOPPED_NOTICE } from "./text.ts";

async function flush() {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const option = (label: string) => ({ label, description: "" });

// 0 問目は単一選択、1 問目は複数選択。
function question(overrides: Partial<Question> = {}): Question {
  return {
    id: "srv-1",
    conversation: { id: "discord:100", config: {} as never },
    questions: [
      {
        question: "どれ",
        header: "方針",
        options: [option("a"), option("b")],
        multiSelect: false,
      },
      {
        question: "どれとどれ",
        header: "対象",
        options: [option("x"), option("y"), option("z")],
        multiSelect: true,
      },
    ],
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
    ...overrides,
  };
}

const requested = (q: Question) =>
  ({ type: "question.requested", question: q }) as ServerEvent;
const resolved = (q: Question, answers: unknown[]) =>
  ({ type: "question.resolved", question: q, answers }) as ServerEvent;
const rejected = (
  q: Question,
  reason: "declined" | "expired" | "cancelled",
  comment?: string,
) =>
  ({ type: "question.rejected", question: q, reason, comment }) as ServerEvent;

type Setup = {
  // 鍵の発行。省くと常に "k1"。
  randomKey?: () => string;
  post?: (message: ComponentMessage) => Promise<string>;
  guildId?: string;
  schedulerChannel?: (name: string) => string | undefined;
  edit?: (messageId: string, message: ComponentMessage) => Promise<void>;
  answer?: (
    id: string,
    json: QuestionAnswer,
  ) => Promise<{ status: number; detail?: string }>;
};

function setup(options: Setup = {}) {
  const { logger, logs } = collectingLogger();
  const posts: { channelId: string; message: ComponentMessage }[] = [];
  const edits: {
    channelId: string;
    messageId: string;
    message: ComponentMessage;
  }[] = [];
  const poster = createPoster({
    idPrefix: "discord",
    guildId: "g1",
    logger,
    resolveChannel: async (channelId) => ({
      kind: "ok",
      guildId: options.guildId ?? "g1",
      send: async () => {},
      sendTyping: async () => {},
      post: async (message) => {
        if (options.post !== undefined) {
          return options.post(message);
        }
        posts.push({ channelId, message });
        return `msg-${posts.length}`;
      },
      edit: async (messageId, message) => {
        if (options.edit) {
          await options.edit(messageId, message);
        }
        edits.push({ channelId, messageId, message });
      },
    }),
  });
  const table = createPendingTable({
    randomKey: options.randomKey ?? (() => "k1"),
  });
  const answered: { id: string; json: QuestionAnswer }[] = [];
  const questions = createQuestions({
    idPrefix: "discord",
    poster,
    table,
    answers: {
      answerQuestion: async (id, json) => {
        answered.push({ id, json });
        return options.answer ? options.answer(id, json) : { status: 204 };
      },
    },
    logger,
    schedulerChannel: options.schedulerChannel,
  });
  return { questions, table, posts, edits, answered, logs };
}

async function posted(options: Setup = {}) {
  const s = setup(options);
  s.questions.onEvent(requested(question()), { duplicate: false });
  await flush();
  return s;
}

function recorder() {
  const calls: string[] = [];
  const record = (name: string) =>
    mock.fn(async (_options?: unknown) => {
      calls.push(name);
    });
  return { calls, record };
}

type Message = { id?: string; components?: unknown[] };

function selectInteraction(
  customId: string,
  values: string[],
  message: Message = {},
) {
  const { calls, record } = recorder();
  const interaction: any = {
    customId,
    values,
    message: { id: "msg-1", components: [{}], content: "元の本文", ...message },
    isButton: () => false,
    isStringSelectMenu: () => true,
    isModalSubmit: () => false,
    deferUpdate: record("deferUpdate"),
    update: record("update"),
    followUp: record("followUp"),
    reply: record("reply"),
  };
  return { interaction, calls };
}

function buttonInteraction(
  customId: string,
  message: Message = {},
  content = "元の本文",
) {
  const { calls, record } = recorder();
  const interaction: any = {
    customId,
    message: { id: "msg-1", components: [{}], ...message, content },
    isButton: () => true,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    deferUpdate: record("deferUpdate"),
    update: record("update"),
    followUp: record("followUp"),
    reply: record("reply"),
    showModal: record("showModal"),
  };
  return { interaction, calls };
}

function modalInteraction(
  customId: string,
  inputs: Record<string, string>,
  fromMessage = true,
  message: Message = {},
) {
  const { calls, record } = recorder();
  const interaction: any = {
    customId,
    message: { id: "msg-1", components: [{}], ...message, content: "元の本文" },
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => true,
    isFromMessage: () => fromMessage,
    fields: { getTextInputValue: (id: string) => inputs[id] ?? "" },
    deferUpdate: record("deferUpdate"),
    update: record("update"),
    followUp: record("followUp"),
    reply: record("reply"),
  };
  return { interaction, calls };
}

const ephemeral = (content: string) => ({
  content,
  flags: MessageFlags.Ephemeral,
});

const draftOf = (s: { table: ReturnType<typeof createPendingTable> }) => {
  const entry = s.table.get("k1");
  return entry?.kind === "question" ? entry.draft : undefined;
};

// 全ての問いに答えた状態にする。
async function answerAll(s: Awaited<ReturnType<typeof posted>>) {
  await s.questions.handle(selectInteraction("qs:k1:sel:0", ["1"]).interaction);
  await s.questions.handle(
    selectInteraction("qs:k1:sel:1", ["0", "2"]).interaction,
  );
  // 描き直しの編集は数えない。後の検査は、その後の編集だけを見る。
  s.edits.length = 0;
}

test("question.requested: 部品付きで投稿し、メッセージ ID を対応表に入れる", async () => {
  const { table, posts } = await posted();
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.channelId, "100");
  assert.ok(posts[0]?.message.content.includes("質問がある"));
  // 問いが 2 つなので select が 2 行とボタンの 1 行。
  assert.equal(posts[0]?.message.components.length, 3);
  assert.equal(table.get("k1")?.messageId, "msg-1");
  assert.equal(table.findByServerId("question", "srv-1")?.key, "k1");
  assert.deepEqual(draftOf({ table }), [
    { selected: [], text: "" },
    { selected: [], text: "" },
  ]);
});

test("question.requested: 重複・対象外・定期実行は投稿しない", async () => {
  const s = setup();
  const conv = (id: string) =>
    question({ conversation: { id, config: {} as never } });
  s.questions.onEvent(requested(question()), { duplicate: true });
  s.questions.onEvent(requested(conv("other:100")), { duplicate: false });
  s.questions.onEvent(
    requested(conv("discord:sched:123e4567-e89b-12d3-a456-426614174000:daily")),
    {
      duplicate: false,
    },
  );
  await flush();
  assert.deepEqual(s.posts, []);
  assert.equal(s.table.get("k1"), undefined);
});

test("question.requested: 投稿先を決められない会話は warn を出して捨てる", async () => {
  const s = setup();
  s.questions.onEvent(
    requested(
      question({ conversation: { id: "discord:abc", config: {} as never } }),
    ),
    { duplicate: false },
  );
  await flush();
  assert.deepEqual(s.posts, []);
  assert.ok(s.logs().some((l) => l.severityText === "WARN"));
});

test("question.requested: 投稿に失敗したら項目を消す", async () => {
  const s = setup({
    post: async () => {
      throw new Error("boom");
    },
  });
  s.questions.onEvent(requested(question()), { duplicate: false });
  await flush();
  assert.equal(s.table.get("k1"), undefined);
  assert.equal(s.table.findByServerId("question", "srv-1"), undefined);
  assert.ok(s.logs().some((l) => l.severityText === "ERROR"));
});

test("question.resolved: 答えを載せた結果に書き換え、部品を外して項目を消す", async () => {
  const s = await posted();
  s.questions.onEvent(
    resolved(question(), [{ labels: ["a"] }, { labels: ["x"], text: "文" }]),
    { duplicate: false },
  );
  await flush();
  assert.equal(s.edits.length, 1);
  assert.equal(s.edits[0]?.messageId, "msg-1");
  assert.deepEqual(s.edits[0]?.message.components, []);
  assert.ok(s.edits[0]?.message.content.includes("答えた。"));
  assert.ok(s.edits[0]?.message.content.includes("入力: 文"));
  assert.equal(s.table.get("k1"), undefined);
});

test("question.rejected: 理由ごとの表示で書き換える", async () => {
  for (const [reason, comment, expected] of [
    ["declined", "だめ", "理由: だめ"],
    ["expired", undefined, "期限が切れた。"],
    ["cancelled", undefined, "打ち切られた。"],
  ] as const) {
    const s = await posted();
    s.questions.onEvent(rejected(question(), reason, comment), {
      duplicate: false,
    });
    await flush();
    assert.ok(s.edits[0]?.message.content.includes(expected), reason);
    assert.equal(s.table.get("k1"), undefined);
  }
});

test("question.resolved: 投稿していない質問は何もしない", async () => {
  const s = setup();
  s.questions.onEvent(resolved(question(), []), { duplicate: false });
  await flush();
  assert.deepEqual(s.edits, []);
});

test("select: 入力中の答えを更新して描き直し、server へは送らない", async () => {
  const s = await posted();
  const { interaction, calls } = selectInteraction("qs:k1:sel:1", ["2", "0"]);
  await s.questions.handle(interaction);
  assert.deepEqual(calls, ["deferUpdate"]);
  assert.deepEqual(draftOf(s)?.[1], { selected: [0, 2], text: "" });
  assert.equal(s.edits.length, 1);
  assert.equal(s.edits[0].messageId, "msg-1");
  const sent = s.edits[0].message;
  assert.ok(sent.content.includes("選択: x、z"));
  const menu = (sent.components[1] as any).toJSON().components[0];
  assert.deepEqual(
    menu.options.map((o: any) => !!o.default),
    [true, false, true],
  );
  assert.deepEqual(s.answered, []);
});

test("select: 範囲外の値は捨てる", async () => {
  const s = await posted();
  await s.questions.handle(
    selectInteraction("qs:k1:sel:0", ["9", "x"]).interaction,
  );
  assert.deepEqual(draftOf(s)?.[0], { selected: [], text: "" });
});

test("自由入力: ボタンは最初の応答で modal を出し、submit で文を入れて描き直す", async () => {
  const s = await posted();
  const button = buttonInteraction("qs:k1:text");
  await s.questions.handle(button.interaction);
  assert.deepEqual(button.calls, ["showModal"]);
  const modal =
    button.interaction.showModal.mock.calls[0].arguments[0].toJSON();
  assert.equal(modal.custom_id, "qs:k1:textModal");
  assert.equal(modal.components.length, 2);

  const submit = modalInteraction("qs:k1:textModal", {
    q0: "  ",
    q1: "追加の指示",
  });
  await s.questions.handle(submit.interaction);
  assert.deepEqual(submit.calls, ["deferUpdate"]);
  assert.deepEqual(draftOf(s), [
    { selected: [], text: "" },
    { selected: [], text: "追加の指示" },
  ]);
  assert.ok(s.edits.at(-1)?.message.content.includes("入力: 追加の指示"));
  assert.deepEqual(s.answered, []);
});

test("自由入力: 単一選択は後の操作が勝つ", async () => {
  const s = await posted();
  await s.questions.handle(selectInteraction("qs:k1:sel:0", ["0"]).interaction);
  await s.questions.handle(
    modalInteraction("qs:k1:textModal", { q0: "文" }).interaction,
  );
  assert.deepEqual(draftOf(s)?.[0], { selected: [], text: "文" });
  await s.questions.handle(selectInteraction("qs:k1:sel:0", ["1"]).interaction);
  assert.deepEqual(draftOf(s)?.[0], { selected: [1], text: "" });
});

test("自由入力: 投稿から開かれていない modal は更新せず reply で断る", async () => {
  const s = await posted();
  const { interaction, calls } = modalInteraction(
    "qs:k1:textModal",
    { q0: "文" },
    false,
  );
  await s.questions.handle(interaction);
  assert.deepEqual(calls, ["reply"]);
  assert.deepEqual(draftOf(s)?.[0], { selected: [], text: "" });
});

test("解決を受けた直後 (書き換えの完了前) の select は投稿に触らず、draft も変えない", async () => {
  const s = await posted();
  s.questions.onEvent(resolved(question(), [{ labels: ["a"] }, {}]), {
    duplicate: false,
  });
  const { interaction, calls } = selectInteraction("qs:k1:sel:0", ["1"]);
  await s.questions.handle(interaction);
  assert.deepEqual(draftOf(s)?.[0], { selected: [], text: "" });
  assert.deepEqual(calls, ["reply"]);
  assert.deepEqual(
    interaction.reply.mock.calls[0].arguments[0],
    ephemeral("既に答えが出たか、期限が切れたか、打ち切られた。"),
  );
  await flush();
  // 投稿を書くのは結果の表示だけ。
  assert.equal(s.edits.length, 1);
  assert.deepEqual(s.edits[0].message.components, []);
});

test("404 で無効になった後の自由入力の modal の submit は描き直さない", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  await answerAll(s);
  await s.questions.handle(buttonInteraction("qs:k1:send").interaction);
  await flush();
  const before = draftOf(s);
  const editsBefore = s.edits.length;
  const submit = modalInteraction("qs:k1:textModal", { q0: "文" });
  await s.questions.handle(submit.interaction);
  await flush();
  assert.deepEqual(draftOf(s), before);
  assert.deepEqual(submit.calls, ["reply"]);
  assert.equal(s.edits.length, editsBefore);
});

// select を受けて描き直しを積んだ後、書き換えが走る前に項目を入れ替える。
async function selectThenReplace(
  s: Awaited<ReturnType<typeof posted>>,
  replace: () => void,
) {
  const { interaction } = selectInteraction("qs:k1:sel:0", ["0"]);
  const deferUpdate = mock.fn(async () => {
    replace();
  });
  interaction.deferUpdate = deferUpdate;
  await s.questions.handle(interaction);
  await flush();
  // 入れ替えが deferUpdate の中で実際に起きたことを確かめる。
  assert.equal(deferUpdate.mock.callCount(), 1);
}

test("描き直しが走る前に項目が消えていたら、投稿に触れず、エラーも出さない", async () => {
  const s = await posted();
  await selectThenReplace(s, () => s.table.delete("k1"));
  assert.deepEqual(s.edits, []);
  assert.deepEqual(
    s.logs().filter((l) => l.severityText === "ERROR"),
    [],
  );
});

test("描き直しが走る前に投稿のメッセージ ID が無い項目へ入れ替わっていたら、投稿に触れない", async () => {
  const s = await posted();
  await selectThenReplace(s, () => {
    s.table.delete("k1");
    s.table.add({
      kind: "question",
      question: question(),
      draft: [
        { selected: [], text: "" },
        { selected: [], text: "" },
      ],
      conversationId: "discord:100",
      channelId: "100",
    });
  });
  assert.equal(s.edits.length, 0);
  assert.deepEqual(
    s.logs().filter((l) => l.severityText === "ERROR"),
    [],
  );
});

const NOT_FOUND = ephemeral("既に答えが出たか、期限が切れたか、打ち切られた。");

test("閉じた投稿の操作は reply だけで、送らず、modal も開かず、投稿に触らない", async () => {
  const s = await posted();
  await answerAll(s);
  s.questions.onEvent(resolved(question(), [{ labels: ["b"] }, {}]), {
    duplicate: false,
  });
  await flush();
  const editsBefore = s.edits.length;
  const send = buttonInteraction("qs:k1:send");
  const text = buttonInteraction("qs:k1:text");
  const decline = buttonInteraction("qs:k1:decline");
  const textModal = modalInteraction("qs:k1:textModal", { q0: "x" });
  const declineModal = modalInteraction("qs:k1:declineModal", { comment: "x" });
  const select = selectInteraction("qs:k1:sel:0", ["0"]);
  for (const { interaction, calls } of [
    send,
    text,
    decline,
    textModal,
    declineModal,
    select,
  ]) {
    await s.questions.handle(interaction);
    assert.deepEqual(calls, ["reply"]);
    assert.deepEqual(interaction.reply.mock.calls[0].arguments[0], NOT_FOUND);
  }
  await flush();
  assert.deepEqual(s.answered, []);
  assert.equal(s.edits.length, editsBefore);
});

test("解決の後 (項目を消した後) に部品の残った投稿を操作しても update しない", async () => {
  const s = await posted();
  s.questions.onEvent(resolved(question(), [{ labels: ["b"] }, {}]), {
    duplicate: false,
  });
  await flush();
  assert.equal(s.table.get("k1"), undefined);
  for (const made of [
    selectInteraction("qs:k1:sel:0", ["0"]),
    buttonInteraction("qs:k1:text"),
    buttonInteraction("qs:k1:send"),
  ]) {
    await s.questions.handle(made.interaction);
    assert.deepEqual(made.calls, ["reply"]);
  }
});

test("select を続けて変えると、前の編集が止まっていても応答は先に返り、後の編集は最新の draft を描く", async () => {
  let release!: () => void;
  let blocked = false;
  const s = await posted({
    edit: () => {
      if (blocked) {
        return Promise.resolve();
      }
      blocked = true;
      return new Promise<void>((resolve) => (release = resolve));
    },
  });
  const first = selectInteraction("qs:k1:sel:0", ["0"]);
  const second = selectInteraction("qs:k1:sel:0", ["1"]);
  const p1 = s.questions.handle(first.interaction);
  const p2 = s.questions.handle(second.interaction);
  await flush();
  // 前の channel.edit が止まっていても、どちらの deferUpdate も呼ばれている。
  assert.deepEqual(first.calls, ["deferUpdate"]);
  assert.deepEqual(second.calls, ["deferUpdate"]);
  assert.equal(s.edits.length, 0);
  // draft は interaction を受けた時点で更新済み。
  assert.deepEqual(draftOf(s)?.[0], { selected: [1], text: "" });
  release();
  await Promise.all([p1, p2]);
  // 走る時点の draft から組むので、どちらの編集も最新の入力を表す。
  assert.equal(s.edits.length, 2);
  const sent = s.edits[1].message;
  assert.ok(sent.content.includes("選択: b"));
  const menu = (sent.components[0] as any).toJSON().components[0];
  assert.deepEqual(
    menu.options.map((o: any) => !!o.default),
    [false, true],
  );
});

test("先の編集が失敗しても、後の描き直しは送られる", async () => {
  let calls = 0;
  const s = await posted({
    edit: async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("boom");
      }
    },
  });
  const first = selectInteraction("qs:k1:sel:0", ["0"]);
  const second = selectInteraction("qs:k1:sel:0", ["1"]);
  await s.questions.handle(first.interaction);
  await s.questions.handle(second.interaction);
  await flush();
  assert.equal(calls, 2);
  assert.equal(s.edits.length, 1);
  assert.ok(s.edits[0].message.content.includes("選択: b"));
});

test("送信: 未回答の問いがあれば ephemeral でその問いを挙げ、送らない", async () => {
  const s = await posted();
  await s.questions.handle(selectInteraction("qs:k1:sel:0", ["0"]).interaction);
  const { interaction, calls } = buttonInteraction("qs:k1:send");
  await s.questions.handle(interaction);
  assert.deepEqual(calls, ["reply"]);
  assert.deepEqual(
    interaction.reply.mock.calls[0].arguments[0],
    ephemeral("答えていない問いがある: Q2。"),
  );
  assert.deepEqual(s.answered, []);
});

test("送信: deferUpdate の後に reply の body を送り、204 では何も出さない", async () => {
  const s = await posted();
  await answerAll(s);
  const { interaction, calls } = buttonInteraction("qs:k1:send");
  await s.questions.handle(interaction);
  assert.deepEqual(calls, ["deferUpdate"]);
  assert.deepEqual(s.answered, [
    {
      id: "srv-1",
      json: {
        answer: "reply",
        answers: [{ labels: ["b"] }, { labels: ["x", "z"] }],
      },
    },
  ]);
  // 書き換えは解決のイベントに任せる。
  assert.deepEqual(s.edits, []);
  assert.ok(s.table.get("k1") !== undefined);
});

test("送信: 自由入力だけで答えた問いは text を送る", async () => {
  const s = await posted();
  await s.questions.handle(
    modalInteraction("qs:k1:textModal", { q0: "文", q1: "別の文" }).interaction,
  );
  await s.questions.handle(buttonInteraction("qs:k1:send").interaction);
  assert.deepEqual(s.answered[0]?.json, {
    answer: "reply",
    answers: [{ text: "文" }, { text: "別の文" }],
  });
});

test("断る: ボタンは modal を出し、submit は理由付きで decline を送る", async () => {
  const s = await posted();
  const button = buttonInteraction("qs:k1:decline");
  await s.questions.handle(button.interaction);
  assert.deepEqual(button.calls, ["showModal"]);
  assert.equal(
    button.interaction.showModal.mock.calls[0].arguments[0].toJSON().custom_id,
    "qs:k1:declineModal",
  );
  const submit = modalInteraction("qs:k1:declineModal", {
    comment: "別の方法で",
  });
  await s.questions.handle(submit.interaction);
  assert.deepEqual(submit.calls, ["deferUpdate"]);
  assert.deepEqual(s.answered, [
    { id: "srv-1", json: { answer: "decline", comment: "別の方法で" } },
  ]);
});

test("断る: 理由が空白だけなら comment を付けずに送る", async () => {
  const s = await posted();
  await s.questions.handle(
    modalInteraction("qs:k1:declineModal", { comment: " \n " }).interaction,
  );
  assert.deepEqual(s.answered, [{ id: "srv-1", json: { answer: "decline" } }]);
});

test("断る: 未回答の問いがあっても送れる", async () => {
  const s = await posted();
  await s.questions.handle(
    modalInteraction("qs:k1:declineModal", {}).interaction,
  );
  assert.equal(s.answered.length, 1);
});

test("送信が 404: 知らせ、無効に書き換えて部品を外すが、項目は残す", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  await answerAll(s);
  const { interaction, calls } = buttonInteraction("qs:k1:send");
  await s.questions.handle(interaction);
  await flush();
  assert.deepEqual(calls, ["deferUpdate", "followUp"]);
  assert.equal(
    interaction.followUp.mock.calls[0].arguments[0].flags,
    MessageFlags.Ephemeral,
  );
  assert.equal(s.edits.length, 1);
  assert.ok(s.edits[0]?.message.content.includes("この投稿は無効になった。"));
  assert.deepEqual(s.edits[0]?.message.components, []);
  assert.ok(s.table.get("k1") !== undefined);
  assert.ok(!s.logs().some((l) => l.severityText === "ERROR"));
});

test("送信が 404 の後に解決が届くと、結果の表示で上書きして項目を消す", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  await answerAll(s);
  await s.questions.handle(buttonInteraction("qs:k1:send").interaction);
  await flush();
  s.questions.onEvent(resolved(question(), [{ labels: ["b"] }, {}]), {
    duplicate: false,
  });
  await flush();
  assert.equal(s.edits.length, 2);
  assert.ok(s.edits[1]?.message.content.includes("答えた。"));
  assert.equal(s.table.get("k1"), undefined);
});

test("解決を受けた後に 404 の書き換えが積まれても、結果の表示を無効で潰さない", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  await answerAll(s);
  s.questions.onEvent(resolved(question(), [{ labels: ["b"] }, {}]), {
    duplicate: false,
  });
  await s.questions.handle(buttonInteraction("qs:k1:send").interaction);
  await flush();
  assert.equal(s.edits.length, 1);
  assert.ok(s.edits[0]?.message.content.includes("答えた。"));
  assert.ok(!s.edits[0]?.message.content.includes("無効"));
  assert.equal(s.table.get("k1"), undefined);
});

test("送信が 400: 送れなかったと知らせ、部品を残して error を出す", async () => {
  const s = await posted({
    answer: async () => ({ status: 400, detail: "bad" }),
  });
  await answerAll(s);
  const { interaction } = buttonInteraction("qs:k1:send");
  await s.questions.handle(interaction);
  await flush();
  assert.deepEqual(
    interaction.followUp.mock.calls[0].arguments[0],
    ephemeral("送れなかった。"),
  );
  assert.deepEqual(s.edits, []);
  assert.ok(s.table.get("k1") !== undefined);
  const error = s.logs().find((l) => l.severityText === "ERROR");
  assert.equal(error?.attributes["http.response.status_code"], 400);
  assert.equal(error?.attributes["todaimori.failure.detail"], "bad");
  assert.equal(error?.attributes["todaimori.question.answer"], "reply");
});

test("送信が 5xx・通信の失敗: もう一度押すよう知らせ、部品を残す", async () => {
  for (const answer of [
    async () => ({ status: 500 }),
    async (): Promise<{ status: number }> => {
      throw new Error("down");
    },
  ]) {
    const s = await posted({ answer });
    await answerAll(s);
    const { interaction } = buttonInteraction("qs:k1:send");
    await s.questions.handle(interaction);
    await flush();
    assert.deepEqual(
      interaction.followUp.mock.calls[0].arguments[0],
      ephemeral("送れなかった。もう一度押す。"),
    );
    assert.deepEqual(s.edits, []);
    assert.ok(s.table.get("k1") !== undefined);
    assert.ok(s.logs().some((l) => l.severityText === "ERROR"));
  }
});

test("古い投稿の select・ボタン: 部品を外して無効にし、ephemeral で伝える", async () => {
  const s = setup();
  for (const { interaction, calls } of [
    selectInteraction("qs:zzzz:sel:0", ["0"]),
    buttonInteraction("qs:zzzz:send"),
  ]) {
    await s.questions.handle(interaction);
    assert.deepEqual(calls, ["update", "followUp"]);
    assert.deepEqual(interaction.update.mock.calls[0].arguments[0], {
      content: "元の本文\n\nこの投稿は無効になった。",
      components: [],
    });
    assert.equal(
      interaction.followUp.mock.calls[0].arguments[0].flags,
      MessageFlags.Ephemeral,
    );
  }
  assert.deepEqual(s.answered, []);
});

test("古い投稿の modal: 投稿から開かれていれば update、そうでなければ reply だけ", async () => {
  const s = setup();
  const fromMessage = modalInteraction("qs:zzzz:declineModal", {}, true);
  await s.questions.handle(fromMessage.interaction);
  assert.deepEqual(fromMessage.calls, ["update", "followUp"]);
  const standalone = modalInteraction("qs:zzzz:declineModal", {}, false);
  await s.questions.handle(standalone.interaction);
  assert.deepEqual(standalone.calls, ["reply"]);
  assert.deepEqual(s.answered, []);
});

test("古い投稿: 部品の無いメッセージなら書き換えず、ephemeral で伝える", async () => {
  const s = setup();
  const { interaction, calls } = buttonInteraction("qs:zzzz:send", {
    components: [],
  });
  await s.questions.handle(interaction);
  assert.deepEqual(calls, ["reply"]);
  assert.deepEqual(
    interaction.reply.mock.calls[0].arguments[0],
    ephemeral("既に答えが出たか、期限が切れたか、打ち切られた。"),
  );
});

test("メッセージ ID が項目と違えば答えを送らず、古い投稿として扱う", async () => {
  const s = await posted();
  await answerAll(s);
  const button = buttonInteraction("qs:k1:send", { id: "msg-old" });
  await s.questions.handle(button.interaction);
  assert.deepEqual(button.calls, ["update", "followUp"]);
  const select = selectInteraction("qs:k1:sel:0", ["0"], { id: "msg-old" });
  await s.questions.handle(select.interaction);
  assert.deepEqual(select.calls, ["update", "followUp"]);
  const modal = modalInteraction("qs:k1:declineModal", {}, true, {
    id: "msg-old",
  });
  await s.questions.handle(modal.interaction);
  assert.deepEqual(modal.calls, ["update", "followUp"]);
  assert.deepEqual(s.answered, []);
  // 古い投稿の select は入力中の答えを変えない。
  assert.deepEqual(draftOf(s)?.[0], { selected: [1], text: "" });
});

test("承認の custom_id や形に合わないものは warn を出して何も応答しない", async () => {
  const s = setup();
  for (const customId of ["unknown", "ap:k1:allow", "qs:k1:sel"]) {
    const { interaction, calls } = buttonInteraction(customId);
    await s.questions.handle(interaction);
    assert.deepEqual(calls, [], customId);
  }
  // select でも、sel 以外の action や知らない custom_id は何も応答しない。
  for (const customId of ["unknown", "qs:k1:send"]) {
    const { interaction, calls } = selectInteraction(customId, ["0"]);
    await s.questions.handle(interaction);
    assert.deepEqual(calls, [], customId);
  }
  const warns = s.logs().filter((l) => l.severityText === "WARN");
  assert.equal(warns.length, 5);
  assert.ok(!JSON.stringify(warns).includes("unknown"));
});

test("答えの中身と comment は debug にだけ載せ、custom id は載せない", async () => {
  const s = await posted({
    answer: async () => ({ status: 400, detail: "bad" }),
  });
  await s.questions.handle(
    modalInteraction("qs:k1:textModal", { q0: "SECRET-TEXT" }).interaction,
  );
  await s.questions.handle(selectInteraction("qs:k1:sel:1", ["0"]).interaction);
  await s.questions.handle(buttonInteraction("qs:k1:send").interaction);
  await s.questions.handle(
    modalInteraction("qs:k1:declineModal", { comment: "SECRET-COMMENT" })
      .interaction,
  );
  await flush();
  for (const log of s.logs().filter((l) => l.severityText !== "DEBUG")) {
    const text = JSON.stringify(log);
    assert.ok(!text.includes("SECRET-TEXT"), text);
    assert.ok(!text.includes("SECRET-COMMENT"), text);
    assert.ok(!text.includes("k1"), text);
  }
  assert.ok(s.logs().some((l) => JSON.stringify(l).includes("SECRET-TEXT")));
  assert.ok(s.logs().some((l) => JSON.stringify(l).includes("SECRET-COMMENT")));
});

// 鍵を k1, k2, ... と順に発行する。
function sequentialKeys() {
  let n = 0;
  return () => `k${++n}`;
}

// 期限 (2030-01-01T00:10:00Z) に猶予の 60 秒を足した時刻。
const ORPHAN_AT = Temporal.Instant.from("2030-01-01T00:10:00Z").add({
  seconds: 60,
});

test("expire: 期限 + 60 秒を過ぎた項目を「結果を受け取れなかった」に書き換え、部品を外して項目を消す", async () => {
  const s = await posted();
  s.questions.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  assert.equal(s.edits.length, 1);
  assert.equal(s.edits[0]?.messageId, "msg-1");
  assert.deepEqual(s.edits[0]?.message.components, []);
  assert.ok(
    s.edits[0]?.message.content.includes(
      "期限を過ぎた。結果は受け取れなかった。",
    ),
  );
  assert.ok(!s.edits[0]?.message.content.includes("期限が切れた。"));
  const warn = s.logs().find((l) => l.severityText === "WARN");
  assert.ok(warn);
  assert.equal(warn.attributes["todaimori.question.id"], "srv-1");
  assert.equal(
    warn.attributes["todaimori.question.expires_at"],
    "2030-01-01T00:10:00Z",
  );
  assert.equal(s.table.get("k1"), undefined);
});

test("expire: 期限 + 60 秒に達していない項目と、期限が読めない項目は触らない", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.questions.onEvent(requested(question({ id: "srv-1" })), {
    duplicate: false,
  });
  s.questions.onEvent(
    requested(question({ id: "srv-2", expiresAt: "読めない" })),
    { duplicate: false },
  );
  await flush();
  // ちょうど境界の時刻では、まだ過ぎていない。
  s.questions.expire(ORPHAN_AT);
  s.questions.expire(Temporal.Instant.from("9999-12-31T00:00:00Z"));
  await flush();
  assert.equal(s.edits.length, 1);
  assert.equal(s.edits[0]?.messageId, "msg-1");
  assert.equal(s.table.get("k1"), undefined);
  assert.notEqual(s.table.get("k2"), undefined);
});

test("expire: 承認の項目は触らない", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.questions.onEvent(requested(question()), { duplicate: false });
  await flush();
  const key = s.table.add({
    kind: "approval",
    approval: { id: "a1", expiresAt: "2030-01-01T00:10:00Z" } as never,
    conversationId: "discord:100",
    channelId: "100",
  });
  s.table.setMessageId(key, "msg-a");
  s.questions.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  assert.deepEqual(
    s.edits.map((edit) => edit.messageId),
    ["msg-1"],
  );
  assert.notEqual(s.table.get(key), undefined);
});

test("expire の後に同じ ID の rejected が届いても、何も起きない", async () => {
  const s = await posted();
  s.questions.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  s.questions.onEvent(rejected(question(), "expired"), { duplicate: false });
  await flush();
  assert.equal(s.edits.length, 1);
});

test("stop: 全項目を停止の表示に書き換え、部品を外して項目を消す", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.questions.onEvent(requested(question({ id: "srv-1" })), {
    duplicate: false,
  });
  s.questions.onEvent(requested(question({ id: "srv-2" })), {
    duplicate: false,
  });
  await flush();
  s.questions.stop();
  await flush();
  assert.equal(s.edits.length, 2);
  for (const edit of s.edits) {
    assert.deepEqual(edit.message.components, []);
    assert.ok(edit.message.content.includes(STOPPED_NOTICE));
  }
  assert.equal(s.table.get("k1"), undefined);
  assert.equal(s.table.get("k2"), undefined);
});

test("stop: messageId が未設定の項目では編集を呼ばない", async () => {
  const s = setup({
    post: async () => {
      throw new Error("boom");
    },
  });
  s.table.add({
    kind: "question",
    question: question(),
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  s.questions.stop();
  await flush();
  assert.deepEqual(s.edits, []);
});

test("question.requested: 投稿先の無い定期実行の質問は待たせずに自動で断る", async () => {
  const s = setup();
  const conv = (id: string) =>
    question({ conversation: { id, config: {} as never } });
  s.questions.onEvent(
    requested(conv("discord:sched:123e4567-e89b-12d3-a456-426614174000:daily")),
    {
      duplicate: false,
    },
  );
  await flush();
  assert.deepEqual(s.posts, []);
  assert.deepEqual(s.answered, [
    {
      id: "srv-1",
      json: {
        answer: "decline",
        comment: "投稿先の無い定期実行なので、自動で断った。",
      },
    },
  ]);
});

test("question.requested: 再現の質問でも投稿先の無い定期実行なら自動で断る", async () => {
  const s = setup();
  s.questions.onEvent(
    requested(
      question({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000:daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: true },
  );
  await flush();
  assert.equal(s.answered.length, 1);
});

test("question.requested: 自動で断るの送信に失敗しても投げずにログへ残す", async () => {
  const s = setup({
    answer: async () => {
      throw new Error("通信失敗");
    },
  });
  s.questions.onEvent(
    requested(
      question({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000:daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: false },
  );
  await flush();
  assert.ok(s.logs().some((l) => l.severityText === "ERROR"));
});

test("question.requested: schedulerChannel が channel を返す定期実行の質問はその channel へ投稿する", async () => {
  const s = setup({
    schedulerChannel: (name) => (name === "daily" ? "555" : undefined),
  });
  s.questions.onEvent(
    requested(
      question({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000:daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: false },
  );
  await flush();
  assert.equal(s.posts[0]?.channelId, "555");
  assert.deepEqual(s.answered, []);
});
