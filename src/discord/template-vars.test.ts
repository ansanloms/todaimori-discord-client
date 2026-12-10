import assert from "node:assert/strict";
import { test } from "node:test";
import { discordTemplateVars } from "./template-vars.ts";
import { collectingLogger } from "../testing/logs.ts";

// 偽の Client。channels は cache から id で引く。fetch は呼ばれたら失敗させる。
function fakeClient(
  channels: Record<string, { name: string | null }>,
  guildName: string | null = "ギルド",
) {
  return {
    guilds: {
      cache: {
        get: (id: string) =>
          id === "g1" && guildName !== null ? { name: guildName } : undefined,
      },
    },
    channels: {
      cache: { get: (id: string) => channels[id] },
      fetch: async () => {
        throw new Error("fetch は呼ばない");
      },
    },
  } as never;
}

test("channel: guild と channel の変数を返し、type は text", async () => {
  const { logger, logs } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ c1: { name: "dev" } }),
    { guildId: "g1" },
    logger,
  );

  assert.deepEqual(
    await vars.forPlace({ kind: "channel", channelId: "c1", voice: false }),
    {
      "discord.guild.id": "g1",
      "discord.guild.name": "ギルド",
      "discord.channel.id": "c1",
      "discord.channel.name": "dev",
      "discord.channel.type": "text",
    },
  );
  assert.equal(logs().length, 0);
});

test("thread (親あり): channel は thread 自身で、親を parent に入れる", async () => {
  const { logger } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ t1: { name: "議論" }, c1: { name: "dev" } }),
    { guildId: "g1" },
    logger,
  );

  assert.deepEqual(
    await vars.forPlace({ kind: "thread", threadId: "t1", parentId: "c1" }),
    {
      "discord.guild.id": "g1",
      "discord.guild.name": "ギルド",
      "discord.channel.id": "t1",
      "discord.channel.name": "議論",
      "discord.channel.type": "thread",
      "discord.channel.parent.id": "c1",
      "discord.channel.parent.name": "dev",
    },
  );
});

test("thread (親なし): parent の変数を入れない", async () => {
  const { logger } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ t1: { name: "議論" } }),
    { guildId: "g1" },
    logger,
  );

  const result = await vars.forPlace({
    kind: "thread",
    threadId: "t1",
    parentId: null,
  });

  assert.equal(result["discord.channel.type"], "thread");
  assert.equal("discord.channel.parent.id" in result, false);
  assert.equal("discord.channel.parent.name" in result, false);
});

test("cache に無い channel は名前を空にして warn を 1 行出し、fetch しない", async () => {
  const { logger, byLevel } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(fakeClient({}), { guildId: "g1" }, logger);

  const result = await vars.forPlace({
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal(result["discord.channel.name"], "");
  assert.equal(result["discord.channel.id"], "c1");
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0].attributes["todaimori.discord.channel.id"], "c1");
});

test("名前を持たない channel も空にして warn を出す", async () => {
  const { logger, byLevel } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ c1: { name: null } }),
    { guildId: "g1" },
    logger,
  );

  const result = await vars.forPlace({
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  assert.equal(result["discord.channel.name"], "");
  assert.equal(byLevel("WARN").length, 1);
});

test("thread の親が cache に無ければ parent.name を空にして warn を出す", async () => {
  const { logger, byLevel } = collectingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ t1: { name: "議論" } }),
    { guildId: "g1" },
    logger,
  );

  const result = await vars.forPlace({
    kind: "thread",
    threadId: "t1",
    parentId: "c1",
  });

  assert.equal(result["discord.channel.name"], "議論");
  assert.equal(result["discord.channel.parent.id"], "c1");
  assert.equal(result["discord.channel.parent.name"], "");
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0].attributes["todaimori.discord.channel.id"], "c1");
});

test("forGuild: guild の変数だけを返す。guild が cache に無ければ名前は空", async () => {
  const { logger, byLevel } = collectingLogger("DEBUG");
  const known = discordTemplateVars(fakeClient({}), { guildId: "g1" }, logger);
  const unknown = discordTemplateVars(
    fakeClient({}, null),
    { guildId: "g1" },
    logger,
  );

  assert.deepEqual(await known.forGuild(), {
    "discord.guild.id": "g1",
    "discord.guild.name": "ギルド",
  });
  assert.equal(byLevel("WARN").length, 0);
  assert.deepEqual(await unknown.forGuild(), {
    "discord.guild.id": "g1",
    "discord.guild.name": "",
  });
  const warns = byLevel("WARN");
  assert.equal(warns.length, 1);
  assert.equal(warns[0].attributes["todaimori.discord.guild.id"], "g1");
});
