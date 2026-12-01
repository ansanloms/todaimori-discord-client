import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { InteractionType, MessageFlags } from "discord.js";
import { createInteractionEntry } from "./interactions.ts";
import { collectingLogger } from "../testing/logs.ts";

const allowed = { guildId: "guild-1", userId: "user-1" };

type FakeOptions = {
  userId?: string;
  bot?: boolean;
  guildId?: string | null;
  autocomplete?: boolean;
  reply?: () => Promise<void>;
};

function fakeInteraction(options: FakeOptions = {}) {
  const autocomplete = options.autocomplete ?? false;
  const reply = mock.fn(options.reply ?? (async (_options: unknown) => {}));
  const respond = mock.fn(async (_options: unknown) => {});
  const interaction: any = {
    user: { bot: options.bot ?? false, id: options.userId ?? "user-1" },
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
  const { logger } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction, reply } = fakeInteraction();

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 1);
  assert.equal(handle.mock.calls[0].arguments[0], interaction);
  assert.equal(reply.mock.callCount(), 0);
});

test("拒否 (repliable) の場合は handle を呼ばず、ephemeral で reply し、理由とユーザー ID を warn に出す", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction, reply } = fakeInteraction({ userId: "user-2" });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(reply.mock.callCount(), 1);
  assert.deepEqual(reply.mock.calls[0].arguments[0], {
    content: "この操作は許可されていない。",
    flags: MessageFlags.Ephemeral,
  });
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(
    warns[0]?.attributes["todaimori.authorization.denial_reason"],
    "user",
  );
  assert.equal(warns[0]?.attributes["todaimori.discord.user.id"], "user-2");
});

test("拒否 (autocomplete) の場合は handle を呼ばず、空の候補を respond する", async () => {
  const { logger } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction, respond } = fakeInteraction({
    userId: "user-2",
    autocomplete: true,
  });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(respond.mock.callCount(), 1);
  assert.deepEqual(respond.mock.calls[0].arguments[0], []);
});

test("拒否時に reply が reject しても、返した関数は reject しない", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({
    userId: "user-2",
    reply: async () => {
      throw new Error("期限切れ");
    },
  });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(byLevel("ERROR").length, 1);
});

test("handle が reject しても、返した関数は reject しない", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {
    throw new Error("失敗");
  });
  const { interaction } = fakeInteraction();

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 1);
  assert.equal(byLevel("ERROR").length, 1);
});

test("bot の interaction なら handle を呼ばず、reason が bot の warn を 1 つ出す", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({ bot: true });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(
    warns[0]?.attributes["todaimori.authorization.denial_reason"],
    "bot",
  );
});

test("DM (guildId が null) の interaction なら handle を呼ばず、reason が guild の warn を 1 つ出す", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({ guildId: null });

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(
    warns[0]?.attributes["todaimori.authorization.denial_reason"],
    "guild",
  );
  // guildId が null の属性は載せない。
  assert.equal(warns[0]?.attributes["todaimori.discord.guild.id"], undefined);
});

test("未知の種別を拒否したときは、warn に種別名の代わりに数値を出す", async () => {
  const { logger, byLevel } = collectingLogger();
  const handle = mock.fn(async (_interaction: unknown) => {});
  const { interaction } = fakeInteraction({ userId: "user-2" });
  interaction.type = 99;

  await createInteractionEntry({ allowed, logger, handle })(interaction);

  assert.equal(handle.mock.callCount(), 0);
  assert.equal(
    byLevel("WARN")[0]?.attributes["todaimori.discord.interaction.type"],
    "99",
  );
});
