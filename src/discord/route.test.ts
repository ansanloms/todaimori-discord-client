import { expect, test } from "bun:test";
import { channelIdOrSkip, routeConversation } from "./route.ts";
import { recordingLogger } from "../testing/logger.ts";

test("routeConversation: 接頭辞が一致して数字の ID なら channel", () => {
  expect(routeConversation("discord", "discord:123456")).toStrictEqual({
    kind: "channel",
    channelId: "123456",
  });
});

test("routeConversation: 接頭辞が一致しなければ foreign", () => {
  expect(routeConversation("discord", "slack:123")).toStrictEqual({
    kind: "foreign",
  });
});

test("routeConversation: 前方一致するだけの別の接頭辞は foreign", () => {
  expect(routeConversation("discord", "discord2:123")).toStrictEqual({
    kind: "foreign",
  });
  expect(routeConversation("discord", "discord")).toStrictEqual({
    kind: "foreign",
  });
});

test("routeConversation: 数字でない残りは invalid", () => {
  expect(routeConversation("discord", "discord:abc")).toStrictEqual({
    kind: "invalid",
  });
  expect(routeConversation("discord", "discord:12a")).toStrictEqual({
    kind: "invalid",
  });
});

test("routeConversation: 空の残りは invalid", () => {
  expect(routeConversation("discord", "discord:")).toStrictEqual({
    kind: "invalid",
  });
});

test("channelIdOrSkip: channel なら ID を返し、ログを出さない", () => {
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
  expect(
    channelIdOrSkip(logger, "discord", "discord:123", {
      dropped: "捨てた",
      invalid: "決められない",
    }),
  ).toBe("123");
  expect(lines).toStrictEqual([]);
});

test("channelIdOrSkip: foreign・scheduler は debug に route 付きで出し、invalid は warn に出す", () => {
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
  const messages = { dropped: "捨てた", invalid: "決められない" };

  expect(channelIdOrSkip(logger, "discord", "slack:1", messages)).toBe(
    undefined,
  );
  expect(
    channelIdOrSkip(logger, "discord", "discord:sched:daily", messages),
  ).toBe(undefined);
  expect(channelIdOrSkip(logger, "discord", "discord:abc", messages)).toBe(
    undefined,
  );

  expect(lines.map((l) => [l.level, l.msg, l.context])).toStrictEqual([
    [
      "debug",
      "捨てた",
      {
        "todaimori.conversation.id": "slack:1",
        "todaimori.conversation.route": "foreign",
      },
    ],
    [
      "debug",
      "捨てた",
      {
        "todaimori.conversation.id": "discord:sched:daily",
        "todaimori.conversation.route": "scheduler",
      },
    ],
    ["warn", "決められない", { "todaimori.conversation.id": "discord:abc" }],
  ]);
});

test("routeConversation: sched: の ID に入った channel へ投稿する", () => {
  expect(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
    ),
  ).toStrictEqual({ kind: "channel", channelId: "555" });
  expect(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:a:b:c",
    ),
  ).toStrictEqual({ kind: "channel", channelId: "555" });
});

test("routeConversation: channel が空の sched: は scheduler", () => {
  expect(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000::daily",
    ),
  ).toStrictEqual({ kind: "scheduler" });
});

test("routeConversation: 旧 ID と channel が数字でない sched: は scheduler", () => {
  expect(routeConversation("discord", "discord:sched:daily")).toStrictEqual({
    kind: "scheduler",
  });
  expect(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:daily",
    ),
  ).toStrictEqual({ kind: "scheduler" });
  expect(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:abc:daily",
    ),
  ).toStrictEqual({ kind: "scheduler" });
});

test("channelIdOrSkip: ID に channel を持つ sched: はその channel を返す", () => {
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
  expect(
    channelIdOrSkip(
      logger,
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
      { dropped: "捨てた", invalid: "決められない" },
    ),
  ).toBe("555");
  expect(lines).toStrictEqual([]);
});

test("routeConversation: task: の ID に入った場所へ投稿する", () => {
  expect(
    routeConversation(
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:review",
    ),
  ).toStrictEqual({ kind: "channel", channelId: "555" });
  expect(
    routeConversation(
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:a:b:c",
    ),
  ).toStrictEqual({ kind: "channel", channelId: "555" });
});

test("routeConversation: 解けない task: の ID は invalid", () => {
  for (const id of [
    "discord:task:review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000::review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000:abc:review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000:review",
  ]) {
    expect(routeConversation("discord", id), id).toStrictEqual({
      kind: "invalid",
    });
  }
});

test("channelIdOrSkip: ID に場所を持つ task: はその場所を返す", () => {
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
  expect(
    channelIdOrSkip(
      logger,
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:review",
      { dropped: "捨てた", invalid: "決められない" },
    ),
  ).toBe("555");
  expect(lines).toStrictEqual([]);
});
