import assert from "node:assert/strict";
import { test } from "node:test";
import { channelIdOrSkip, routeConversation } from "./route.ts";
import { collectingLogger } from "../testing/logs.ts";

test("routeConversation: 接頭辞が一致して数字の ID なら channel", () => {
  assert.deepEqual(routeConversation("discord", "discord:123456"), {
    kind: "channel",
    channelId: "123456",
  });
});

test("routeConversation: 接頭辞が一致しなければ foreign", () => {
  assert.deepEqual(routeConversation("discord", "slack:123"), {
    kind: "foreign",
  });
});

test("routeConversation: 前方一致するだけの別の接頭辞は foreign", () => {
  assert.deepEqual(routeConversation("discord", "discord2:123"), {
    kind: "foreign",
  });
  assert.deepEqual(routeConversation("discord", "discord"), {
    kind: "foreign",
  });
});

test("routeConversation: 数字でない残りは invalid", () => {
  assert.deepEqual(routeConversation("discord", "discord:abc"), {
    kind: "invalid",
  });
  assert.deepEqual(routeConversation("discord", "discord:12a"), {
    kind: "invalid",
  });
});

test("routeConversation: 空の残りは invalid", () => {
  assert.deepEqual(routeConversation("discord", "discord:"), {
    kind: "invalid",
  });
});

test("channelIdOrSkip: channel なら ID を返し、ログを出さない", () => {
  const { logger, lines } = collectingLogger("DEBUG");
  assert.equal(
    channelIdOrSkip(logger, "discord", "discord:123", {
      dropped: "捨てた",
      invalid: "決められない",
    }),
    "123",
  );
  assert.deepEqual(lines, []);
});

test("channelIdOrSkip: foreign・scheduler は debug に route 付きで出し、invalid は warn に出す", () => {
  const { logger, logs } = collectingLogger("DEBUG");
  const messages = { dropped: "捨てた", invalid: "決められない" };

  assert.equal(
    channelIdOrSkip(logger, "discord", "slack:1", messages),
    undefined,
  );
  assert.equal(
    channelIdOrSkip(logger, "discord", "discord:sched:daily", messages),
    undefined,
  );
  assert.equal(
    channelIdOrSkip(logger, "discord", "discord:abc", messages),
    undefined,
  );

  assert.deepEqual(
    logs().map((l) => [l.severityText, l.body, l.attributes]),
    [
      [
        "DEBUG",
        "捨てた",
        {
          "todaimori.conversation.id": "slack:1",
          "todaimori.conversation.route": "foreign",
        },
      ],
      [
        "DEBUG",
        "捨てた",
        {
          "todaimori.conversation.id": "discord:sched:daily",
          "todaimori.conversation.route": "scheduler",
        },
      ],
      ["WARN", "決められない", { "todaimori.conversation.id": "discord:abc" }],
    ],
  );
});

test("routeConversation: sched: の ID に入った channel へ投稿する", () => {
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
    ),
    { kind: "channel", channelId: "555" },
  );
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:a:b:c",
    ),
    { kind: "channel", channelId: "555" },
  );
});

test("routeConversation: channel が空の sched: は scheduler", () => {
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000::daily",
    ),
    { kind: "scheduler" },
  );
});

test("routeConversation: 旧 ID と channel が数字でない sched: は scheduler", () => {
  assert.deepEqual(routeConversation("discord", "discord:sched:daily"), {
    kind: "scheduler",
  });
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:daily",
    ),
    { kind: "scheduler" },
  );
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:abc:daily",
    ),
    { kind: "scheduler" },
  );
});

test("channelIdOrSkip: ID に channel を持つ sched: はその channel を返す", () => {
  const { logger, lines } = collectingLogger("DEBUG");
  assert.equal(
    channelIdOrSkip(
      logger,
      "discord",
      "discord:sched:123e4567-e89b-12d3-a456-426614174000:555:daily",
      { dropped: "捨てた", invalid: "決められない" },
    ),
    "555",
  );
  assert.deepEqual(lines, []);
});

test("routeConversation: task: の ID に入った場所へ投稿する", () => {
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:review",
    ),
    { kind: "channel", channelId: "555" },
  );
  assert.deepEqual(
    routeConversation(
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:a:b:c",
    ),
    { kind: "channel", channelId: "555" },
  );
});

test("routeConversation: 解けない task: の ID は invalid", () => {
  for (const id of [
    "discord:task:review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000::review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000:abc:review",
    "discord:task:123e4567-e89b-12d3-a456-426614174000:review",
  ]) {
    assert.deepEqual(routeConversation("discord", id), { kind: "invalid" }, id);
  }
});

test("channelIdOrSkip: ID に場所を持つ task: はその場所を返す", () => {
  const { logger, lines } = collectingLogger("DEBUG");
  assert.equal(
    channelIdOrSkip(
      logger,
      "discord",
      "discord:task:123e4567-e89b-12d3-a456-426614174000:555:review",
      { dropped: "捨てた", invalid: "決められない" },
    ),
    "555",
  );
  assert.deepEqual(lines, []);
});
