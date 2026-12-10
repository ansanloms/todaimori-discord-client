import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { voice } from "./voice.ts";
import type { JoinResult, LeaveResult } from "../voice.ts";
import {
  fakeInteraction as fakeInteractionOf,
  setupCommand,
} from "./fixture.ts";

const fakeInteraction = (subcommand: string) =>
  fakeInteractionOf({ subcommand });

function setup(env: {
  joinVoice?: (userId: string) => Promise<JoinResult>;
  leaveVoice?: () => Promise<LeaveResult>;
}) {
  return setupCommand(voice, env).handle;
}

const joinCases: [JoinResult, string][] = [
  ["joined", "VC に入った。"],
  ["not_in_voice", "実行者が VC にいない。"],
  ["failed", "VC に入れなかった。"],
];

for (const [result, content] of joinCases) {
  test(`voice join は ${result} のとき「${content}」と返す`, async () => {
    const joinVoice = mock.fn(async (_userId: string) => result);
    const handle = setup({ joinVoice });
    const { interaction, editReply } = fakeInteraction("join");
    await handle(interaction);
    assert.deepEqual(joinVoice.mock.calls[0].arguments, ["user-1"]);
    assert.deepEqual(editReply.mock.calls[0].arguments, [{ content }]);
  });
}

const leaveCases: [LeaveResult, string][] = [
  ["left", "VC から出た。"],
  ["not_joined", "VC に入っていない。"],
];

for (const [result, content] of leaveCases) {
  test(`voice leave は ${result} のとき「${content}」と返す`, async () => {
    const handle = setup({ leaveVoice: async () => result });
    const { interaction, editReply } = fakeInteraction("leave");
    await handle(interaction);
    assert.deepEqual(editReply.mock.calls[0].arguments, [{ content }]);
  });
}
