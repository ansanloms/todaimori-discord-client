import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { restart } from "./restart.ts";
import { fakeInteraction, setupCommand } from "./fixture.ts";

test("再起動する旨を返し、応答を送り終えた後に restart を 1 回だけ呼ぶ", async () => {
  const order: string[] = [];
  const { interaction, editReply } = fakeInteraction({
    subcommand: "restart",
  });
  editReply.mock.mockImplementation(async () => {
    order.push("editReply");
  });
  const restartEnv = mock.fn(() => {
    order.push("restart");
  });
  const { handle } = setupCommand(restart, { restart: restartEnv });

  await handle(interaction);

  assert.deepEqual(editReply.mock.calls[0].arguments[0], {
    content: "再起動する。",
  });
  assert.equal(restartEnv.mock.callCount(), 1);
  assert.deepEqual(order, ["editReply", "restart"]);
});
