import { inspect } from "node:util";
import { expect, mock, test } from "bun:test";
import { MessageFlags } from "discord.js";
import type { ServerEvent } from "../server/events.ts";
import { recordingLogger } from "../testing/logger.ts";
import type { ApprovalAnswer } from "../server/answers.ts";
import type { Approval } from "../server/state.ts";
import { createApprovals } from "./approvals.ts";
import { createPendingTable } from "./pending.ts";
import { createPoster } from "./post.ts";
import type { ComponentMessage } from "./post.ts";
import { STOPPED_NOTICE } from "./text.ts";
import { flush } from "../testing/flush.ts";

function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "srv-1",
    conversation: { id: "discord:100", config: {} as never },
    toolName: "Bash",
    input: { command: "SECRET-INPUT" },
    rules: ["Bash(ls)"],
    requestedAt: "2030-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:10:00Z",
    ...overrides,
  };
}

const requested = (a: Approval) =>
  ({ type: "approval.requested", approval: a }) as ServerEvent;
const resolved = (a: Approval) =>
  ({ type: "approval.resolved", approval: a }) as ServerEvent;
const rejected = (
  a: Approval,
  reason: "declined" | "expired" | "cancelled",
  comment?: string,
) =>
  ({ type: "approval.rejected", approval: a, reason, comment }) as ServerEvent;

type Setup = {
  // 鍵の発行。省くと常に "k1"。
  randomKey?: () => string;
  post?: (message: ComponentMessage) => Promise<string>;
  guildId?: string;
  edit?: (messageId: string, message: ComponentMessage) => Promise<void>;
  answer?: (
    id: string,
    json: ApprovalAnswer,
  ) => Promise<{ status: number; detail?: string }>;
};

function setup(options: Setup = {}) {
  const logger = recordingLogger();
  const { lines } = logger;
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
        if (options.edit !== undefined) {
          await options.edit(messageId, message);
        }
        edits.push({ channelId, messageId, message });
      },
    }),
  });
  const table = createPendingTable({
    randomKey: options.randomKey ?? (() => "k1"),
  });
  const answered: { id: string; json: ApprovalAnswer }[] = [];
  const approvals = createApprovals({
    idPrefix: "discord",
    poster,
    table,
    answers: {
      answerApproval: async (id, json) => {
        answered.push({ id, json });
        return options.answer ? options.answer(id, json) : { status: 204 };
      },
    },
    logger,
  });
  return { approvals, table, posts, edits, answered, lines, poster };
}

function buttonInteraction(
  customId: string,
  content = "元の本文",
  message: { id?: string; components?: unknown[] } = {},
) {
  const calls: string[] = [];
  const record = <T>(name: string) =>
    mock(async (_options?: unknown) => {
      calls.push(name);
      return undefined as T;
    });
  const interaction: any = {
    customId,
    message: { id: "msg-1", components: [{}], ...message, content },
    isButton: () => true,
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
  comment: string,
  fromMessage = true,
  message: { id?: string; components?: unknown[] } = {},
) {
  const calls: string[] = [];
  const record = (name: string) =>
    mock(async (_options?: unknown) => {
      calls.push(name);
    });
  const interaction: any = {
    customId,
    message: {
      id: "msg-1",
      components: [{}],
      ...message,
      content: "元の本文",
    },
    isButton: () => false,
    isModalSubmit: () => true,
    isFromMessage: () => fromMessage,
    fields: {
      getTextInputValue: (id: string) => (id === "comment" ? comment : ""),
    },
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

async function posted(options: Setup = {}) {
  const s = setup(options);
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  await flush();
  return s;
}

test("approval.requested: 部品付きで投稿し、メッセージ ID を対応表に入れる", async () => {
  const { table, posts } = await posted();
  expect(posts.length).toBe(1);
  expect(posts[0]?.channelId).toBe("100");
  expect(posts[0]?.message.content.includes("承認を求めている: `Bash`")).toBe(
    true,
  );
  expect(posts[0]?.message.components.length).toBe(1);
  expect(table.get("k1")?.messageId).toBe("msg-1");
  expect(table.findByServerId("approval", "srv-1")?.key).toBe("k1");
});

test("approval.requested: 重複・対象外・定期実行は投稿しない", async () => {
  const s = setup();
  const conv = (id: string) =>
    approval({ conversation: { id, config: {} as never } });
  s.approvals.onEvent(requested(approval()), { duplicate: true });
  s.approvals.onEvent(requested(conv("other:100")), { duplicate: false });
  s.approvals.onEvent(
    requested(
      conv("discord:sched:123e4567-e89b-12d3-a456-426614174000::daily"),
    ),
    {
      duplicate: false,
    },
  );
  await flush();
  expect(s.posts).toStrictEqual([]);
  expect(s.table.get("k1")).toBe(undefined);
});

test("approval.requested: 投稿先を決められない会話は warn を出して捨てる", async () => {
  const s = setup();
  s.approvals.onEvent(
    requested(
      approval({ conversation: { id: "discord:abc", config: {} as never } }),
    ),
    { duplicate: false },
  );
  await flush();
  expect(s.posts).toStrictEqual([]);
  expect(s.lines.some((l) => l.level === "warn")).toBe(true);
});

test("approval.requested: 投稿に失敗したら項目を消す", async () => {
  const s = setup({
    post: async () => {
      throw new Error("boom");
    },
  });
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  await flush();
  expect(s.table.get("k1")).toBe(undefined);
  expect(s.table.findByServerId("approval", "srv-1")).toBe(undefined);
  expect(s.lines.some((l) => l.level === "error")).toBe(true);
});

test("approval.requested: 別ギルドの channel なら項目を消す", async () => {
  const s = setup({ guildId: "other" });
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  await flush();
  expect(s.table.get("k1")).toBe(undefined);
});

test("approval.resolved: 結果に書き換え、部品を外して項目を消す", async () => {
  const s = await posted();
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.messageId).toBe("msg-1");
  expect(s.edits[0]?.message.components).toStrictEqual([]);
  expect(s.edits[0]?.message.content.includes("許可された。")).toBe(true);
  expect(s.table.get("k1")).toBe(undefined);
});

test("approval.rejected: 理由ごとの表示で書き換える", async () => {
  for (const [reason, comment, expected] of [
    ["declined", "だめ", "理由: だめ"],
    ["expired", undefined, "期限が切れた。"],
    ["cancelled", undefined, "打ち切られた。"],
  ] as const) {
    const s = await posted();
    s.approvals.onEvent(rejected(approval(), reason, comment), {
      duplicate: false,
    });
    await flush();
    expect(s.edits[0]?.message.content.includes(expected), reason).toBe(true);
    expect(s.table.get("k1")).toBe(undefined);
  }
});

test("approval.resolved: 投稿していない承認は何もしない", async () => {
  const s = setup();
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits).toStrictEqual([]);
});

test("approval.resolved: 投稿の完了より先に届いても投稿の後に書き換える", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const s = setup({
    post: async () => {
      await gate;
      order.push("post");
      return "msg-late";
    },
  });
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits.length).toBe(0);
  release();
  await flush();
  expect(order).toStrictEqual(["post"]);
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.messageId).toBe("msg-late");
  expect(s.table.get("k1")).toBe(undefined);
});

test("approval.resolved: 投稿に失敗していれば編集しない", async () => {
  const s = setup({
    post: async () => {
      throw new Error("boom");
    },
  });
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits).toStrictEqual([]);
  expect(s.table.get("k1")).toBe(undefined);
});

test("ボタン: 許可・常に許可・拒否は deferUpdate の後に答えを送る", async () => {
  for (const [action, json] of [
    ["allow", { answer: "allow" }],
    ["always", { answer: "allowAlways" }],
    ["deny", { answer: "deny" }],
  ] as const) {
    const s = await posted();
    const { interaction, calls } = buttonInteraction(`ap:k1:${action}`);
    await s.approvals.handle(interaction);
    expect(s.answered, action).toStrictEqual([{ id: "srv-1", json }]);
    // 204 では利用者へ何も出さず、書き換えは解決のイベントに任せる。
    expect(calls, action).toStrictEqual(["deferUpdate"]);
    expect(s.edits).toStrictEqual([]);
    expect(s.table.get("k1") !== undefined).toBe(true);
  }
});

test("ボタン: 理由を付けて拒否は最初の応答で modal を出す", async () => {
  const s = await posted();
  const { interaction, calls } = buttonInteraction("ap:k1:reason");
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["showModal"]);
  expect(interaction.showModal.mock.calls[0][0].toJSON().custom_id).toBe(
    "ap:k1:reasonModal",
  );
  expect(s.answered).toStrictEqual([]);
});

test("modal: 理由が空白だけなら ephemeral で断り、送らない", async () => {
  const s = await posted();
  const { interaction, calls } = modalInteraction("ap:k1:reasonModal", " \n ");
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["reply"]);
  expect(interaction.reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
  expect(s.answered).toStrictEqual([]);
});

test("modal: 投稿から開かれていなければ ephemeral で再試行を促し、送らない", async () => {
  const s = await posted();
  const { interaction, calls } = modalInteraction(
    "ap:k1:reasonModal",
    "理由",
    false,
  );
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["reply"]);
  expect(interaction.reply.mock.calls[0][0]).toStrictEqual(
    ephemeral("送れなかった。もう一度押す。"),
  );
  expect(s.answered).toStrictEqual([]);
});

test("modal: 理由があれば deferUpdate の後に comment 付きの deny を送る", async () => {
  const s = await posted();
  const { interaction, calls } = modalInteraction(
    "ap:k1:reasonModal",
    "別の方法で",
  );
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["deferUpdate"]);
  expect(s.answered).toStrictEqual([
    { id: "srv-1", json: { answer: "deny", comment: "別の方法で" } },
  ]);
});

test("送信が 404: 知らせ、無効に書き換えて部品を外すが、項目は残す", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  const { interaction, calls } = buttonInteraction("ap:k1:allow");
  await s.approvals.handle(interaction);
  await flush();
  expect(calls).toStrictEqual(["deferUpdate", "followUp"]);
  expect(interaction.followUp.mock.calls[0][0].flags).toBe(
    MessageFlags.Ephemeral,
  );
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.message.content.includes("この投稿は無効になった。")).toBe(
    true,
  );
  expect(s.edits[0]?.message.components).toStrictEqual([]);
  expect(s.table.get("k1") !== undefined).toBe(true);
  expect(!s.lines.some((l) => l.level === "error")).toBe(true);
});

test("送信が 404 の後に解決が届くと、結果の表示で上書きして項目を消す", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  const { interaction } = buttonInteraction("ap:k1:allow");
  await s.approvals.handle(interaction);
  await flush();
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits.length).toBe(2);
  expect(s.edits[1]?.message.content.includes("許可された。")).toBe(true);
  expect(s.table.get("k1")).toBe(undefined);
});

test("解決を受けた後に 404 の書き換えが積まれても、結果の表示を無効で潰さない", async () => {
  const s = await posted({ answer: async () => ({ status: 404 }) });
  // 解決のイベントが先。投稿の編集が終わる前に 404 の経路が走る。
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  const { interaction } = buttonInteraction("ap:k1:allow");
  await s.approvals.handle(interaction);
  await flush();
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.message.content.includes("許可された。")).toBe(true);
  expect(!s.edits[0]?.message.content.includes("無効")).toBe(true);
  expect(s.table.get("k1")).toBe(undefined);
});

test("解決の書き換えが失敗しても項目を消す", async () => {
  const s = await posted({
    edit: async () => {
      throw new Error("boom");
    },
  });
  s.approvals.onEvent(resolved(approval()), { duplicate: false });
  await flush();
  expect(s.edits).toStrictEqual([]);
  expect(s.table.get("k1")).toBe(undefined);
  expect(s.table.findByServerId("approval", "srv-1")).toBe(undefined);
});

test("送信が 400: 送れなかったと知らせ、部品を残して error を出す", async () => {
  const s = await posted({
    answer: async () => ({ status: 400, detail: "bad" }),
  });
  const { interaction } = buttonInteraction("ap:k1:always");
  await s.approvals.handle(interaction);
  await flush();
  expect(interaction.followUp.mock.calls[0][0]).toStrictEqual(
    ephemeral("送れなかった。"),
  );
  expect(s.edits).toStrictEqual([]);
  expect(s.table.get("k1") !== undefined).toBe(true);
  const error = s.lines.find((l) => l.level === "error");
  expect(error?.context["http.response.status_code"]).toBe(400);
  expect(error?.context["todaimori.failure.detail"]).toBe("bad");
  expect(error?.context["todaimori.approval.answer"]).toBe("allowAlways");
});

test("送信が 5xx・通信の失敗: もう一度押すよう知らせ、部品を残す", async () => {
  for (const answer of [
    async () => ({ status: 500 }),
    async (): Promise<{ status: number }> => {
      throw new Error("down");
    },
  ]) {
    const s = await posted({ answer });
    const { interaction } = buttonInteraction("ap:k1:allow");
    await s.approvals.handle(interaction);
    await flush();
    expect(interaction.followUp.mock.calls[0][0]).toStrictEqual(
      ephemeral("送れなかった。もう一度押す。"),
    );
    expect(s.edits).toStrictEqual([]);
    expect(s.table.get("k1") !== undefined).toBe(true);
    expect(s.lines.some((l) => l.level === "error")).toBe(true);
  }
});

test("閉じた投稿の操作は reply だけで、送らず、modal も開かず、投稿に触らない", async () => {
  const NOT_FOUND = ephemeral(
    "既に答えが出たか、期限が切れたか、打ち切られた。",
  );
  // 解決で項目を消した後 (部品の残った投稿)、404 で無効にした後 (項目が残る) の両方。
  for (const close of ["resolved", "invalid"] as const) {
    const s = await posted({ answer: async () => ({ status: 404 }) });
    if (close === "resolved") {
      s.approvals.onEvent(resolved(approval()), { duplicate: false });
    } else {
      await s.approvals.handle(buttonInteraction("ap:k1:allow").interaction);
    }
    await flush();
    const answeredBefore = s.answered.length;
    const editsBefore = s.edits.length;
    const made = [
      buttonInteraction("ap:k1:allow"),
      buttonInteraction("ap:k1:always"),
      buttonInteraction("ap:k1:deny"),
      buttonInteraction("ap:k1:reason"),
      modalInteraction("ap:k1:reasonModal", "理由"),
    ];
    for (const { interaction, calls } of made) {
      await s.approvals.handle(interaction);
      expect(calls, close).toStrictEqual(["reply"]);
      expect(interaction.reply.mock.calls[0][0]).toStrictEqual(NOT_FOUND);
    }
    await flush();
    expect(s.answered.length, close).toBe(answeredBefore);
    expect(s.edits.length, close).toBe(editsBefore);
  }
});

test("古い投稿のボタン: 部品を外して無効にし、ephemeral で伝える", async () => {
  const s = setup();
  const { interaction, calls } = buttonInteraction("ap:zzzz:allow", "元の本文");
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["update", "followUp"]);
  expect(interaction.update.mock.calls[0][0]).toStrictEqual({
    content: "元の本文\n\nこの投稿は無効になった。",
    components: [],
  });
  expect(interaction.followUp.mock.calls[0][0].flags).toBe(
    MessageFlags.Ephemeral,
  );
  expect(s.answered).toStrictEqual([]);
});

test("古い投稿の modal: 投稿から開かれていれば update、そうでなければ reply だけ", async () => {
  const s = setup();
  const fromMessage = modalInteraction("ap:zzzz:reasonModal", "x", true);
  await s.approvals.handle(fromMessage.interaction);
  expect(fromMessage.calls).toStrictEqual(["update", "followUp"]);

  const standalone = modalInteraction("ap:zzzz:reasonModal", "x", false);
  await s.approvals.handle(standalone.interaction);
  expect(standalone.calls).toStrictEqual(["reply"]);
  expect(standalone.interaction.reply.mock.calls[0][0].flags).toBe(
    MessageFlags.Ephemeral,
  );
  expect(s.answered).toStrictEqual([]);
});

test("古い投稿の modal: 部品の無いメッセージなら書き換えず、ephemeral で伝える", async () => {
  const s = setup();
  const { interaction, calls } = modalInteraction(
    "ap:zzzz:reasonModal",
    "x",
    true,
    { components: [] },
  );
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["reply"]);
  expect(interaction.reply.mock.calls[0][0]).toStrictEqual(
    ephemeral("既に答えが出たか、期限が切れたか、打ち切られた。"),
  );
  expect(s.answered).toStrictEqual([]);
});

test("古い投稿のボタン: 部品の無いメッセージなら書き換えない", async () => {
  const s = setup();
  const { interaction, calls } = buttonInteraction("ap:zzzz:allow", "本文", {
    components: [],
  });
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["reply"]);
});

test("ボタン: メッセージ ID が項目と違えば答えを送らず、古い投稿として扱う", async () => {
  const s = await posted();
  const { interaction, calls } = buttonInteraction("ap:k1:allow", "本文", {
    id: "msg-old",
  });
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["update", "followUp"]);
  expect(s.answered).toStrictEqual([]);
  expect(s.table.get("k1") !== undefined).toBe(true);
});

test("modal: メッセージ ID が項目と違えば答えを送らず、古い投稿として扱う", async () => {
  const s = await posted();
  const { interaction, calls } = modalInteraction(
    "ap:k1:reasonModal",
    "理由",
    true,
    { id: "msg-old" },
  );
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual(["update", "followUp"]);
  expect(s.answered).toStrictEqual([]);
});

test("対応する処理が無い custom_id は warn を出して何も応答しない", async () => {
  const s = setup();
  const { interaction, calls } = buttonInteraction("unknown");
  await s.approvals.handle(interaction);
  expect(calls).toStrictEqual([]);
  const warn = s.lines.find((l) => l.level === "warn");
  expect(warn).toBeTruthy();
  expect(!inspect(warn, { depth: Infinity }).includes("unknown")).toBe(true);
});

test("input と comment は debug にだけ載せる", async () => {
  const s = await posted({
    answer: async () => ({ status: 400, detail: "bad" }),
  });
  const { interaction } = modalInteraction(
    "ap:k1:reasonModal",
    "SECRET-COMMENT",
  );
  await s.approvals.handle(interaction);
  await flush();
  for (const log of s.lines.filter((l) => l.level !== "debug")) {
    const text = inspect(log, { depth: Infinity });
    expect(!text.includes("SECRET-INPUT"), text).toBe(true);
    expect(!text.includes("SECRET-COMMENT"), text).toBe(true);
    expect(!text.includes("k1"), text).toBe(true);
  }
  expect(
    s.lines.some((l) =>
      inspect(l, { depth: Infinity }).includes("SECRET-INPUT"),
    ),
  ).toBe(true);
  expect(
    s.lines.some((l) =>
      inspect(l, { depth: Infinity }).includes("SECRET-COMMENT"),
    ),
  ).toBe(true);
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
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.messageId).toBe("msg-1");
  expect(s.edits[0]?.message.components).toStrictEqual([]);
  expect(
    s.edits[0]?.message.content.includes(
      "期限を過ぎた。結果は受け取れなかった。",
    ),
  ).toBe(true);
  expect(!s.edits[0]?.message.content.includes("期限が切れた。")).toBe(true);
  const warn = s.lines.find((l) => l.level === "warn");
  expect(warn).toBeTruthy();
  if (!warn) {
    expect.unreachable();
  }
  expect(warn.context["todaimori.approval.id"]).toBe("srv-1");
  expect(warn.context["todaimori.approval.expires_at"]).toBe(
    "2030-01-01T00:10:00Z",
  );
  expect(s.table.get("k1")).toBe(undefined);
});

test("expire: 期限 + 60 秒に達していない項目と、期限が読めない項目は触らない", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.approvals.onEvent(requested(approval({ id: "srv-1" })), {
    duplicate: false,
  });
  s.approvals.onEvent(
    requested(approval({ id: "srv-2", expiresAt: "読めない" })),
    { duplicate: false },
  );
  await flush();
  // ちょうど境界の時刻では、まだ過ぎていない。
  s.approvals.expire(ORPHAN_AT);
  s.approvals.expire(Temporal.Instant.from("9999-12-31T00:00:00Z"));
  await flush();
  expect(s.edits.length).toBe(1);
  expect(s.edits[0]?.messageId).toBe("msg-1");
  expect(s.table.get("k1")).toBe(undefined);
  expect(s.table.get("k2")).not.toBe(undefined);
});

test("expire: Temporal の上限に近い期限でも投げず、項目を閉じない", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.approvals.onEvent(
    requested(approval({ id: "srv-1", expiresAt: "+275760-09-13T00:00:00Z" })),
    { duplicate: false },
  );
  await flush();
  expect(() =>
    s.approvals.expire(Temporal.Instant.from("+275760-09-13T00:00:00Z")),
  ).not.toThrow();
  await flush();
  expect(s.edits.length).toBe(0);
  expect(s.table.get("k1")).not.toBe(undefined);
});

test("expire: 質問の項目は触らない", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.approvals.onEvent(requested(approval()), { duplicate: false });
  await flush();
  const key = s.table.add({
    kind: "question",
    question: { id: "q1", expiresAt: "2030-01-01T00:10:00Z" } as never,
    draft: [],
    conversationId: "discord:100",
    channelId: "100",
  });
  s.table.setMessageId(key, "msg-q");
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  expect(s.edits.map((edit) => edit.messageId)).toStrictEqual(["msg-1"]);
  expect(s.table.get(key)).not.toBe(undefined);
});

test("expire: 書き換えが終わらない間は、見回りを重ねても書き換えを 1 回しか積まない", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let editCalls = 0;
  const s = await posted({
    edit: async () => {
      editCalls += 1;
      await gate;
    },
  });
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 30_001 }));
  await flush();
  expect(editCalls).toBe(1);
  expect(s.lines.filter((l) => l.level === "warn").length).toBe(1);
  release();
  await flush();
  expect(s.table.get("k1")).toBe(undefined);
});

test("expire: 対応表から消えた鍵が再び登録されたら、見回りの対象に戻る", async () => {
  let editCalls = 0;
  const s = await posted({
    edit: async () => {
      editCalls += 1;
    },
  });
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  expect(editCalls).toBe(1);
  expect(s.table.get("k1")).toBe(undefined);
  // 鍵が消えたことを見回りで覚え直させる。
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 30_001 }));
  s.approvals.onEvent(requested(approval({ id: "srv-2" })), {
    duplicate: false,
  });
  await flush();
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 60_001 }));
  await flush();
  expect(editCalls).toBe(2);
});

test("expire の後に同じ ID の rejected が届いても、何も起きない", async () => {
  const s = await posted();
  s.approvals.expire(ORPHAN_AT.add({ milliseconds: 1 }));
  await flush();
  s.approvals.onEvent(rejected(approval(), "expired"), { duplicate: false });
  await flush();
  expect(s.edits.length).toBe(1);
});

test("stop: 全項目を停止の表示に書き換え、部品を外して項目を消す", async () => {
  const s = setup({ randomKey: sequentialKeys() });
  s.approvals.onEvent(requested(approval({ id: "srv-1" })), {
    duplicate: false,
  });
  s.approvals.onEvent(requested(approval({ id: "srv-2" })), {
    duplicate: false,
  });
  await flush();
  s.approvals.stop();
  await flush();
  expect(s.edits.length).toBe(2);
  for (const edit of s.edits) {
    expect(edit.message.components).toStrictEqual([]);
    expect(edit.message.content.includes(STOPPED_NOTICE)).toBe(true);
  }
  expect(s.table.get("k1")).toBe(undefined);
  expect(s.table.get("k2")).toBe(undefined);
});

test("stop: messageId が未設定の項目では編集を呼ばない", async () => {
  const s = setup({
    post: async () => {
      throw new Error("boom");
    },
  });
  s.table.add({
    kind: "approval",
    approval: approval(),
    conversationId: "discord:100",
    channelId: "100",
  });
  s.approvals.stop();
  await flush();
  expect(s.edits).toStrictEqual([]);
});

test("approval.requested: 投稿先の無い定期実行の承認は待たせずに自動で拒否する", async () => {
  const s = setup();
  const conv = (id: string) =>
    approval({ conversation: { id, config: {} as never } });
  s.approvals.onEvent(
    requested(
      conv("discord:sched:123e4567-e89b-12d3-a456-426614174000::daily"),
    ),
    {
      duplicate: false,
    },
  );
  await flush();
  expect(s.posts).toStrictEqual([]);
  expect(s.answered).toStrictEqual([
    {
      id: "srv-1",
      json: {
        answer: "deny",
        comment: "投稿先の無い定期実行なので、自動で拒否した。",
      },
    },
  ]);
});

test("approval.requested: 再現の承認でも投稿先の無い定期実行なら自動で拒否する", async () => {
  const s = setup();
  s.approvals.onEvent(
    requested(
      approval({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000::daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: true },
  );
  await flush();
  expect(s.answered.length).toBe(1);
});

test("approval.requested: 自動で拒否するの送信に失敗しても投げずにログへ残す", async () => {
  const s = setup({
    answer: async () => {
      throw new Error("通信失敗");
    },
  });
  s.approvals.onEvent(
    requested(
      approval({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000::daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: false },
  );
  await flush();
  expect(s.lines.some((l) => l.level === "error")).toBe(true);
});

test("approval.requested: ID に channel を持つ定期実行の承認はその channel へ投稿する", async () => {
  const s = setup();
  s.approvals.onEvent(
    requested(
      approval({
        conversation: {
          id: "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
          config: {} as never,
        },
      }),
    ),
    { duplicate: false },
  );
  await flush();
  expect(s.posts[0]?.channelId).toBe("555");
  expect(s.answered).toStrictEqual([]);
});
