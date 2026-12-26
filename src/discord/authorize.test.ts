import { expect, test } from "bun:test";
import { authorize } from "./authorize.ts";

const allowed = { guildId: "guild-1", userIds: ["user-1", "user-3"] };

test("ギルドとユーザーが一致すれば null を返す", () => {
  expect(authorize(allowed, { userId: "user-1", guildId: "guild-1" })).toBe(
    null,
  );
});

test("ギルドが不一致なら guild を返す", () => {
  expect(authorize(allowed, { userId: "user-1", guildId: "guild-2" })).toBe(
    "guild",
  );
});

test("ギルドが null (DM) なら guild を返す", () => {
  expect(authorize(allowed, { userId: "user-1", guildId: null })).toBe("guild");
});

test("ユーザーが不一致なら user を返す", () => {
  expect(authorize(allowed, { userId: "user-2", guildId: "guild-1" })).toBe(
    "user",
  );
});

test("許可リストの 2 人目のユーザーなら null を返す", () => {
  expect(authorize(allowed, { userId: "user-3", guildId: "guild-1" })).toBe(
    null,
  );
});

test("複数に当たる場合は guild → user の先頭の理由を返す", () => {
  expect(authorize(allowed, { userId: "user-2", guildId: "guild-2" })).toBe(
    "guild",
  );
});
