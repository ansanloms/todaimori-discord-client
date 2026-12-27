// テスト用。commands の test が共有する interaction と Env の作り物を返す。
// 本番のコードから import しない。
import { mock } from "bun:test";
import { InteractionType, type Interaction } from "discord.js";
import { recordingLogger } from "../../testing/logger.ts";
import { todaimori } from "./index.ts";
import type { Env } from "./env.ts";

type FakeInteractionOptions = {
  group?: string;
  subcommand: string;
  channelId?: string;
  channel?: unknown;
  // getString が返す値。
  name?: string;
};

// deferReply と editReply の呼び出しを覚える interaction を作る。content は最初の editReply の本文を返す。
export function fakeInteraction(options: FakeInteractionOptions) {
  const deferReply = mock(async (_options: unknown) => {});
  const editReply = mock(async (_options: unknown) => {});
  const interaction = {
    type: InteractionType.ApplicationCommand,
    channelId: options.channelId ?? "channel-1",
    user: { id: "user-1" },
    channel: options.channel ?? null,
    commandName: "todaimori",
    isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => options.group ?? null,
      getSubcommand: () => options.subcommand,
      getString: () => options.name,
    },
    deferReply,
    editReply,
  } as unknown as Interaction;
  const content = () =>
    (editReply.mock.calls[0][0] as { content: string }).content;
  return { interaction, deferReply, editReply, content };
}

// Env の既定。Env に項目が増えたらここだけを直す。
export function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    logger: recordingLogger(),
    idPrefix: "prefix",
    stopConversation: async () => 204,
    resetConversation: async () => ({ kind: "done", existed: true }),
    conversationStatus: () => {
      throw new Error("未使用である。");
    },
    listSchedulers: async () => ({ status: 200, items: [] }),
    triggerScheduler: async () => 204,
    runTask: async () => ({ kind: "ok" }),
    listTasks: () => [],
    listLocalSchedulers: () => [],
    joinVoice: async () => "joined",
    leaveVoice: async () => "left",
    restart: () => {},
    ...overrides,
  };
}

// todaimori の handler を返す。出たログは lines と linesOf で読む。
export function setupCommand(overrides: Partial<Env> = {}) {
  const logger = recordingLogger("DEBUG");
  const { lines, linesOf } = logger;
  const handle = todaimori.handler(fakeEnv({ ...overrides, logger }));
  return { handle, lines, linesOf };
}
