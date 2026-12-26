import { expect, mock, test } from "bun:test";
import { stop } from "./stop.ts";
import {
  fakeInteraction as fakeInteractionOf,
  setupCommand,
} from "./fixture.ts";

function setup(stopConversation: (id: string) => Promise<number>) {
  return setupCommand(stop, { stopConversation });
}

const fakeInteraction = (channelId?: string) =>
  fakeInteractionOf({ subcommand: "stop", channelId });

test("会話 ID で stopConversation を呼ぶ", async () => {
  const stopConversation = mock(async (_id: string) => 204);
  const { handle } = setup(stopConversation);
  const { interaction } = fakeInteraction("channel-9");

  await handle(interaction);

  expect(stopConversation.mock.calls.length).toBe(1);
  expect(stopConversation.mock.calls[0][0]).toBe("prefix:channel-9");
});

test("status 204 は止めた旨を返す", async () => {
  const { handle, byLevel } = setup(async () => 204);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "実行を止めた。",
  });
  expect(byLevel("ERROR").length).toBe(0);
});

test("status 404 は会話が無い旨を返す", async () => {
  const { handle, byLevel } = setup(async () => 404);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "この場所の会話はまだ無い。",
  });
  expect(byLevel("ERROR").length).toBe(0);
});

test("status 500 は失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => 500);
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "停止に失敗した (status 500)。",
  });
  expect(byLevel("ERROR").length).toBe(1);
});

test("stopConversation が reject したら、失敗の旨を返し、error を 1 行出す", async () => {
  const { handle, byLevel } = setup(async () => {
    throw new Error("timeout");
  });
  const { interaction, editReply } = fakeInteraction();

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "処理に失敗した。",
  });
  expect(byLevel("ERROR").length).toBe(1);
});
