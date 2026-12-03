import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize } from "./authorize.ts";

const allowed = { guildId: "guild-1", userIds: ["user-1", "user-3"] };

test("ギルドとユーザーが一致すれば null を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-1", guildId: "guild-1" }),
    null,
  );
});

test("ギルドが不一致なら guild を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-1", guildId: "guild-2" }),
    "guild",
  );
});

test("ギルドが null (DM) なら guild を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-1", guildId: null }),
    "guild",
  );
});

test("ユーザーが不一致なら user を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-2", guildId: "guild-1" }),
    "user",
  );
});

test("許可リストの 2 人目のユーザーなら null を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-3", guildId: "guild-1" }),
    null,
  );
});

test("複数に当たる場合は guild → user の先頭の理由を返す", () => {
  assert.equal(
    authorize(allowed, { userId: "user-2", guildId: "guild-2" }),
    "guild",
  );
});
