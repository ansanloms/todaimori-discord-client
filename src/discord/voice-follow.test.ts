import { expect, test } from "bun:test";
import { createVoiceFollow } from "./voice-follow.ts";
import type { JoinResult, LeaveResult } from "./voice.ts";
import { recordingLogger } from "../testing/logger.ts";

function setup(options: {
  // 全 VC の autoJoin。省くと true。
  autoJoin?: boolean;
  // 指定すると、ここに挙げた VC だけ autoJoin が true になる。
  autoJoinIn?: string[];
  userIds?: string[];
  channels?: Record<string, string>;
  bot?: string | null;
  joinResult?: JoinResult;
}) {
  const logger = recordingLogger();
  const { linesOf } = logger;
  const calls: string[] = [];
  const follow = createVoiceFollow({
    logger,
    autoJoin: (channelId) =>
      options.autoJoinIn?.includes(channelId) ?? options.autoJoin ?? true,
    userIds: options.userIds ?? ["u1"],
    userChannel: (userId) => options.channels?.[userId] ?? null,
    botChannel: () => options.bot ?? null,
    join: async (userId): Promise<JoinResult> => {
      calls.push(`join:${userId}`);
      return options.joinResult ?? "joined";
    },
    leave: async (): Promise<LeaveResult> => {
      calls.push("leave");
      return "left";
    },
  });
  return { follow, calls, linesOf };
}

test("autoJoin が false で、許可ユーザがいなくなれば出る", async () => {
  const { follow, calls } = setup({ autoJoin: false, bot: "c1" });
  await follow.sync();
  expect(calls).toStrictEqual(["leave"]);
});

test("autoJoin が false で、許可ユーザが別の VC へ移れば出る (追わない)", async () => {
  const { follow, calls } = setup({
    autoJoin: false,
    channels: { u1: "c2" },
    bot: "c1",
  });
  await follow.sync();
  expect(calls).toStrictEqual(["leave"]);
});

test("autoJoin が false で、bot が VC におらず許可ユーザが VC にいても入らない", async () => {
  const { follow, calls } = setup({ autoJoin: false, channels: { u1: "c1" } });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("autoJoin が false で、bot が許可ユーザと同じ VC にいれば何もしない", async () => {
  const { follow, calls } = setup({
    autoJoin: false,
    channels: { u1: "c1" },
    bot: "c1",
  });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("bot が許可ユーザのいる VC に既にいれば何もしない", async () => {
  const { follow, calls } = setup({ channels: { u1: "c1" }, bot: "c1" });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("許可ユーザが VC にいて bot がいなければ入る", async () => {
  const { follow, calls, linesOf } = setup({ channels: { u1: "c1" } });
  await follow.sync();
  expect(calls).toStrictEqual(["join:u1"]);
  expect(linesOf("info").length).toBe(1);
});

test("bot が別の VC にいれば、許可ユーザの VC へ移る", async () => {
  const { follow, calls } = setup({ channels: { u1: "c1" }, bot: "c2" });
  await follow.sync();
  expect(calls).toStrictEqual(["join:u1"]);
});

test("入れなかったら warn ログを出す", async () => {
  const { follow, linesOf } = setup({
    channels: { u1: "c1" },
    joinResult: "failed",
  });
  await follow.sync();
  expect(linesOf("warn").length).toBe(1);
});

test("VC に許可ユーザがいなくなり、bot が VC にいれば出る", async () => {
  const { follow, calls, linesOf } = setup({ bot: "c1" });
  await follow.sync();
  expect(calls).toStrictEqual(["leave"]);
  expect(linesOf("info").length).toBe(1);
});

test("VC に許可ユーザも bot もいなければ何もしない", async () => {
  const { follow, calls } = setup({});
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("許可ユーザが別々の VC にいれば、userIds で最初にいるユーザに付く", async () => {
  const { follow, calls } = setup({
    userIds: ["u1", "u2", "u3"],
    channels: { u2: "c2", u3: "c3" },
  });
  await follow.sync();
  expect(calls).toStrictEqual(["join:u2"]);
});

test("bot がいずれかの許可ユーザと同じ VC にいれば、順が後でも動かない", async () => {
  const { follow, calls } = setup({
    userIds: ["u1", "u2"],
    channels: { u1: "c1", u2: "c2" },
    bot: "c2",
  });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("許可ユーザのいる VC のうち、autoJoin が true の VC にだけ入る", async () => {
  const { follow, calls } = setup({
    userIds: ["u1", "u2"],
    channels: { u1: "c1", u2: "c2" },
    autoJoinIn: ["c2"],
  });
  await follow.sync();
  expect(calls).toStrictEqual(["join:u2"]);
});

test("許可ユーザのいる VC がどれも autoJoin が false なら入らない", async () => {
  const { follow, calls } = setup({
    channels: { u1: "c1" },
    autoJoinIn: ["c2"],
  });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("許可ユーザが autoJoin が false の VC へ移れば、bot は出る", async () => {
  const { follow, calls } = setup({
    channels: { u1: "c2" },
    bot: "c1",
    autoJoinIn: ["c1"],
  });
  await follow.sync();
  expect(calls).toStrictEqual(["leave"]);
});

test("bot が許可ユーザと同じ VC にいる間は、その VC の autoJoin が false でも出ない", async () => {
  const { follow, calls } = setup({
    channels: { u1: "c1" },
    bot: "c1",
    autoJoinIn: ["c2"],
  });
  await follow.sync();
  expect(calls).toStrictEqual([]);
});

test("状況が同じなら、sync を重ねて呼んでも入退室は 1 回だけ", async () => {
  const options: Parameters<typeof setup>[0] = { channels: { u1: "c1" } };
  const { follow, calls } = setup(options);
  await follow.sync();
  options.bot = "c1";
  await follow.sync();
  await follow.sync();
  expect(calls).toStrictEqual(["join:u1"]);

  options.channels = {};
  await follow.sync();
  options.bot = null;
  await follow.sync();
  expect(calls).toStrictEqual(["join:u1", "leave"]);
});
