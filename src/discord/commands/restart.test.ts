import { expect, mock, test } from "bun:test";
import { restart } from "./restart.ts";
import { fakeInteraction, setupCommand } from "./fixture.ts";

test("再起動する旨を返し、応答を送り終えた後に restart を 1 回だけ呼ぶ", async () => {
  const order: string[] = [];
  const { interaction, editReply } = fakeInteraction({
    subcommand: "restart",
  });
  editReply.mockImplementation(async () => {
    order.push("editReply");
  });
  const restartEnv = mock(() => {
    order.push("restart");
  });
  const { handle } = setupCommand(restart, { restart: restartEnv });

  await handle(interaction);

  expect(editReply.mock.calls[0][0]).toStrictEqual({
    content: "再起動する。",
  });
  expect(restartEnv.mock.calls.length).toBe(1);
  expect(order).toStrictEqual(["editReply", "restart"]);
});
