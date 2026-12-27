import { expect, test } from "bun:test";
import type { Interaction, VoiceState } from "discord.js";
import { collectingLogger } from "../testing/logs.ts";
import { createBotHandlers } from "./handlers.ts";

function setup() {
  const calls: string[] = [];
  const handlers = createBotHandlers({
    // bot の変化が self 判定だけで無視されることを確かめるため、bot の ID も許可する。
    allowed: { guildId: "g1", userIds: ["u1", "bot"] },
    logger: collectingLogger().logger,
    client: { user: { id: "bot" } },
    slash: async () => {
      calls.push("slash");
    },
    pending: {
      approvals: {
        handle: async () => {
          calls.push("approvals");
        },
      },
      questions: {
        handle: async () => {
          calls.push("questions");
        },
      },
    },
    send: async () => {},
    voiceFollow: {
      sync: async () => {
        calls.push("sync");
      },
    },
  });
  return { handlers, calls };
}

function interaction(kind: "component" | "modal" | "command", customId = "") {
  return {
    user: { id: "u1" },
    guildId: "g1",
    customId,
    isMessageComponent: () => kind === "component",
    isModalSubmit: () => kind === "modal",
  } as unknown as Interaction;
}

test.each([
  ["component", "qs:a:send", "questions"],
  ["modal", "qs:a:textModal", "questions"],
  ["component", "ap:a:allow", "approvals"],
  ["component", "解釈できない", "approvals"],
  ["command", "", "slash"],
] as const)("%s (%s) は %s へ渡す", async (kind, customId, expected) => {
  const { handlers, calls } = setup();
  await handlers.onInteraction(interaction(kind, customId));
  expect(calls).toStrictEqual([expected]);
});

function voiceState(id: string, channelId: string | null, guildId = "g1") {
  return { id, channelId, guild: { id: guildId } } as unknown as VoiceState;
}

test("許可ユーザの入室で VC への出入りを揃える", async () => {
  const { handlers, calls } = setup();
  await handlers.onVoiceStateUpdate(
    voiceState("u1", null),
    voiceState("u1", "c1"),
  );
  expect(calls).toStrictEqual(["sync"]);
});

test.each([
  ["bot 自身", "bot", null, "c1", "g1"],
  ["channel が変わらない", "u1", "c1", "c1", "g1"],
  ["許可しないユーザ", "u2", null, "c1", "g1"],
  ["別の guild", "u1", null, "c1", "g2"],
])("%s の変化は無視する", async (_name, id, before, after, guildId) => {
  const { handlers, calls } = setup();
  await handlers.onVoiceStateUpdate(
    voiceState(id, before, guildId),
    voiceState(id, after, guildId),
  );
  expect(calls).toStrictEqual([]);
});
