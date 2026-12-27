import { expect, test } from "bun:test";
import { discordTemplateVars } from "./template-vars.ts";
import { recordingLogger } from "../testing/logger.ts";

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
  const logger = recordingLogger("DEBUG");
  const { lines } = logger;
  const vars = discordTemplateVars(
    fakeClient({ c1: { name: "dev" } }),
    { guildId: "g1" },
    logger,
  );

  expect(
    await vars.forPlace({ kind: "channel", channelId: "c1", voice: false }),
  ).toStrictEqual({
    "discord.guild.id": "g1",
    "discord.guild.name": "ギルド",
    "discord.channel.id": "c1",
    "discord.channel.name": "dev",
    "discord.channel.type": "text",
  });
  expect(lines.length).toBe(0);
});

test("thread (親あり): channel は thread 自身で、親を parent に入れる", async () => {
  const logger = recordingLogger("DEBUG");
  const vars = discordTemplateVars(
    fakeClient({ t1: { name: "議論" }, c1: { name: "dev" } }),
    { guildId: "g1" },
    logger,
  );

  expect(
    await vars.forPlace({ kind: "thread", threadId: "t1", parentId: "c1" }),
  ).toStrictEqual({
    "discord.guild.id": "g1",
    "discord.guild.name": "ギルド",
    "discord.channel.id": "t1",
    "discord.channel.name": "議論",
    "discord.channel.type": "thread",
    "discord.channel.parent.id": "c1",
    "discord.channel.parent.name": "dev",
  });
});

test("thread (親なし): parent の変数を入れない", async () => {
  const logger = recordingLogger("DEBUG");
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

  expect(result["discord.channel.type"]).toBe("thread");
  expect("discord.channel.parent.id" in result).toBe(false);
  expect("discord.channel.parent.name" in result).toBe(false);
});

test("cache に無い channel は名前を空にして warn を 1 行出し、fetch しない", async () => {
  const logger = recordingLogger("DEBUG");
  const { linesOf } = logger;
  const vars = discordTemplateVars(fakeClient({}), { guildId: "g1" }, logger);

  const result = await vars.forPlace({
    kind: "channel",
    channelId: "c1",
    voice: false,
  });

  expect(result["discord.channel.name"]).toBe("");
  expect(result["discord.channel.id"]).toBe("c1");
  const warns = linesOf("warn");
  expect(warns.length).toBe(1);
  expect(warns[0].context["todaimori.discord.channel.id"]).toBe("c1");
});

test("名前を持たない channel も空にして warn を出す", async () => {
  const logger = recordingLogger("DEBUG");
  const { linesOf } = logger;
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

  expect(result["discord.channel.name"]).toBe("");
  expect(linesOf("warn").length).toBe(1);
});

test("thread の親が cache に無ければ parent.name を空にして warn を出す", async () => {
  const logger = recordingLogger("DEBUG");
  const { linesOf } = logger;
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

  expect(result["discord.channel.name"]).toBe("議論");
  expect(result["discord.channel.parent.id"]).toBe("c1");
  expect(result["discord.channel.parent.name"]).toBe("");
  const warns = linesOf("warn");
  expect(warns.length).toBe(1);
  expect(warns[0].context["todaimori.discord.channel.id"]).toBe("c1");
});

test("forGuild: guild の変数だけを返す。guild が cache に無ければ名前は空", async () => {
  const logger = recordingLogger("DEBUG");
  const { linesOf } = logger;
  const known = discordTemplateVars(fakeClient({}), { guildId: "g1" }, logger);
  const unknown = discordTemplateVars(
    fakeClient({}, null),
    { guildId: "g1" },
    logger,
  );

  expect(await known.forGuild()).toStrictEqual({
    "discord.guild.id": "g1",
    "discord.guild.name": "ギルド",
  });
  expect(linesOf("warn").length).toBe(0);
  expect(await unknown.forGuild()).toStrictEqual({
    "discord.guild.id": "g1",
    "discord.guild.name": "",
  });
  const warns = linesOf("warn");
  expect(warns.length).toBe(1);
  expect(warns[0].context["todaimori.discord.guild.id"]).toBe("g1");
});
