import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize } from "./authorize.ts";

const allowed = { guildId: "guild-1", userId: "user-1" };

test("ギルドとユーザーが一致し、bot でなければ null を返す", () => {
  assert.equal(
    authorize(allowed, { bot: false, userId: "user-1", guildId: "guild-1" }),
    null,
  );
});

test("bot なら、ギルドとユーザーが一致していても bot を返す", () => {
  assert.equal(
    authorize(allowed, { bot: true, userId: "user-1", guildId: "guild-1" }),
    "bot",
  );
});

test("ギルドが不一致なら guild を返す", () => {
  assert.equal(
    authorize(allowed, { bot: false, userId: "user-1", guildId: "guild-2" }),
    "guild",
  );
});

test("ギルドが null (DM) なら guild を返す", () => {
  assert.equal(
    authorize(allowed, { bot: false, userId: "user-1", guildId: null }),
    "guild",
  );
});

test("ユーザーが不一致なら user を返す", () => {
  assert.equal(
    authorize(allowed, { bot: false, userId: "user-2", guildId: "guild-1" }),
    "user",
  );
});

test("複数に当たる場合は bot → guild → user の先頭の理由を返す", () => {
  assert.equal(
    authorize(allowed, { bot: true, userId: "user-2", guildId: "guild-2" }),
    "bot",
  );
  assert.equal(
    authorize(allowed, { bot: false, userId: "user-2", guildId: "guild-2" }),
    "guild",
  );
});
