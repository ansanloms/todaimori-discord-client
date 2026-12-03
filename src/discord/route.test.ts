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

test("routeConversation: sched: は scheduler", () => {
  assert.deepEqual(routeConversation("discord", "discord:sched:daily"), {
    kind: "scheduler",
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

test("routeConversation: resolver が ID を返す sched: は channel", () => {
  assert.deepEqual(
    routeConversation("discord", "discord:sched:daily", (name) =>
      name === "daily" ? "555" : undefined,
    ),
    { kind: "channel", channelId: "555" },
  );
});

test("routeConversation: resolver が undefined を返す sched: は scheduler のまま", () => {
  assert.deepEqual(
    routeConversation("discord", "discord:sched:daily", () => undefined),
    { kind: "scheduler" },
  );
});

test("routeConversation: sched: より後ろすべてを名前として resolver に渡す", () => {
  const names: string[] = [];
  routeConversation("discord", "discord:sched:a:b:c", (name) => {
    names.push(name);
    return undefined;
  });
  assert.deepEqual(names, ["a:b:c"]);
});

test("routeConversation: resolver は sched: 以外では呼ばれない", () => {
  let called = false;
  const resolver = () => {
    called = true;
    return "1";
  };
  routeConversation("discord", "discord:123", resolver);
  routeConversation("discord", "slack:sched:a", resolver);
  assert.equal(called, false);
});

test("channelIdOrSkip: resolver が ID を返す sched: はその ID を返す", () => {
  const { logger, lines } = collectingLogger("DEBUG");
  assert.equal(
    channelIdOrSkip(
      logger,
      "discord",
      "discord:sched:daily",
      { dropped: "捨てた", invalid: "決められない" },
      () => "555",
    ),
    "555",
  );
  assert.deepEqual(lines, []);
});
