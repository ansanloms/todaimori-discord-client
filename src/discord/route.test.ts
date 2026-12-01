import assert from "node:assert/strict";
import { test } from "node:test";
import { routeConversation } from "./route.ts";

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
