import { expect, mock, test } from "bun:test";
import { InteractionType, MessageFlags } from "discord.js";
import { createInteractionEntry } from "./interactions.ts";
import { recordingLogger } from "../testing/logger.ts";

const allowed = { guildId: "guild-1", userIds: ["user-1"] };

type FakeOptions = {
  userId?: string;
  guildId?: string | null;
  autocomplete?: boolean;
  reply?: () => Promise<void>;
};

function fakeInteraction(options: FakeOptions = {}) {
  const autocomplete = options.autocomplete ?? false;
  const reply = mock(options.reply ?? (async (_options: unknown) => {}));
  const respond = mock(async (_options: unknown) => {});
  const interaction: any = {
    user: { id: options.userId ?? "user-1" },
    guildId: options.guildId === undefined ? "guild-1" : options.guildId,
    type: autocomplete
      ? InteractionType.ApplicationCommandAutocomplete
      : InteractionType.ApplicationCommand,
    isRepliable: () => !autocomplete,
    isAutocomplete: () => autocomplete,
    reply,
    respond,
  };
  return { interaction, reply, respond };
}

test("通る場合は handle が 1 回呼ばれ、reply は呼ばれない", async () => {
  const logger = recordingLogger();
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction, reply } = fakeInteraction();

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(1);
  expect(handle.mock.calls[0][0]).toBe(interaction);
  expect(reply.mock.calls.length).toBe(0);
});

test("拒否 (repliable) の場合は handle を呼ばず、ephemeral で reply し、理由とユーザー ID を warn に出す", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction, reply } = fakeInteraction({ userId: "user-2" });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(0);
  expect(reply.mock.calls.length).toBe(1);
  expect(reply.mock.calls[0][0]).toStrictEqual({
    content: "この操作は許可されていない。",
    flags: MessageFlags.Ephemeral,
  });
  const warns = linesOf("warn");
  expect(warns.length).toBe(1);
  expect(warns[0]?.context["todaimori.authorization.denial_reason"]).toBe(
    "user",
  );
  expect(warns[0]?.context["todaimori.discord.user.id"]).toBe("user-2");
});

test("拒否 (autocomplete) の場合は handle を呼ばず、空の候補を respond する", async () => {
  const logger = recordingLogger();
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction, respond } = fakeInteraction({
    userId: "user-2",
    autocomplete: true,
  });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(0);
  expect(respond.mock.calls.length).toBe(1);
  expect(respond.mock.calls[0][0]).toStrictEqual([]);
});

test("拒否時に reply が reject しても、返した関数は reject しない", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({
    userId: "user-2",
    reply: async () => {
      throw new Error("期限切れ");
    },
  });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(0);
  expect(linesOf("error").length).toBe(1);
});

test("handle が reject しても、返した関数は reject しない", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_interaction: unknown) => {
    throw new Error("失敗");
  });
  const { interaction } = fakeInteraction();

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(1);
  expect(linesOf("error").length).toBe(1);
});

test("DM (guildId が null) の interaction なら handle を呼ばず、reason が guild の warn を 1 つ出す", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({ guildId: null });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(0);
  const warns = linesOf("warn");
  expect(warns.length).toBe(1);
  expect(warns[0]?.context["todaimori.authorization.denial_reason"]).toBe(
    "guild",
  );
  // guildId が null の属性は載せない。
  expect(warns[0]?.context["todaimori.discord.guild.id"]).toBe(null);
});

test("未知の種別を拒否したときは、warn に種別名の代わりに数値を出す", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const handle = mock(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({ userId: "user-2" });
  interaction.type = 99;

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  expect(handle.mock.calls.length).toBe(0);
  expect(
    linesOf("warn")[0]?.context["todaimori.discord.interaction.type"],
  ).toBe("99");
});
