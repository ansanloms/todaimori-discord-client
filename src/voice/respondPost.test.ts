import { expect, test } from "bun:test";
import { createPoster } from "../discord/post.ts";
import { createSpeakers } from "../discord/speakers.ts";
import { createVoice } from "../discord/voice.ts";
import type { ServerEvent } from "../server/events.ts";
import { conversationId } from "../settings/resolve.ts";
import { flush } from "../testing/flush.ts";
import { recordingLogger } from "../testing/logger.ts";
import { createResponder, endReading, readAloudAndPost } from "./respond.ts";
import { createSpeaker } from "./speak.ts";

const vcId = conversationId("p", {
  kind: "channel",
  channelId: "100",
  voice: true,
});
const voicevox = {
  speaker: 3,
  speedScale: null,
  pitchScale: null,
  intonationScale: null,
};

function created(text: string, message = "m1", correlationId?: string) {
  return {
    type: "message.created",
    conversation: { id: vcId },
    message: { id: message, text },
    correlationId,
  } as unknown as ServerEvent;
}

function delta(text: string) {
  return {
    type: "message.delta",
    conversation: { id: vcId },
    message: { id: "m1" },
    text,
  } as unknown as ServerEvent;
}

// eventsHandler.ts と同じく、判定の結果を readAloudAndPost に渡す。
function setup(
  options: {
    synthesize?: (text: string) => Promise<Buffer | null>;
    play?: () => Promise<boolean>;
    response?: boolean;
    channelId?: () => string | null;
  } = {},
) {
  const logger = recordingLogger();
  const sent: string[] = [];
  const speakers = createSpeakers();
  const poster = createPoster({
    idPrefix: "p",
    guildId: "g1",
    logger,
    speaker: (id) => speakers.take(id),
    resolveChannel: async () => ({
      kind: "ok",
      guildId: "g1",
      send: async (content) => {
        sent.push(content);
      },
      sendTyping: async () => {},
      post: async () => "m",
      edit: async () => {},
    }),
  });
  const speaker = createSpeaker({
    logger,
    synthesize: options.synthesize ?? (async (text) => Buffer.from(text)),
    play: options.play ?? (async () => true),
    halt: () => {},
  });
  const responder = createResponder();
  const feed = (event: ServerEvent) => {
    const decision = responder.onEvent({
      event,
      ttsEnabled: true,
      channelId: options.channelId ? options.channelId() : "100",
      idPrefix: "p",
      response: options.response ?? false,
      voicevox,
    });
    readAloudAndPost({ logger, speaker, poster }, event, decision);
    speakers.onEvent(event);
  };
  return { feed, sent, speaker, poster, speakers, responder };
}

const never = <T>() => new Promise<T>(() => {});

test("読み上げた応答は、chat.response が false なら投稿しない", async () => {
  const { feed, sent } = setup();
  feed(created("一。二。"));
  await flush();
  expect(sent).toStrictEqual([]);
});

test("chat.response が true なら、読み上げを待たずに投稿する", async () => {
  const { feed, sent } = setup({ response: true, synthesize: never });
  feed(created("一。"));
  await flush();
  expect(sent).toStrictEqual(["一。"]);
});

test("合成に失敗した応答は投稿する", async () => {
  const { feed, sent } = setup({ synthesize: async () => null });
  feed(created("一。"));
  await flush();
  expect(sent).toStrictEqual(["一。"]);
});

test("再生に失敗した応答は投稿する", async () => {
  for (const play of [
    async () => false,
    async () => {
      throw new Error("play");
    },
  ]) {
    const { feed, sent } = setup({ play });
    feed(created("一。"));
    await flush();
    expect(sent).toStrictEqual(["一。"]);
  }
});

test("delta の一部の文だけ失敗した応答は、全文を投稿する", async () => {
  const { feed, sent } = setup({
    synthesize: async (text) => (text === "一。" ? null : Buffer.from(text)),
  });
  feed(delta("一。"));
  await flush();
  feed(delta("二。"));
  feed(created("一。二。"));
  await flush();
  expect(sent).toStrictEqual(["一。二。"]);
});

test("発音するものが無い断片を含む応答は、読み上げたら投稿しない", async () => {
  const { feed, sent } = setup({
    synthesize: async (text) => Buffer.from(text === "」" ? "" : text),
  });
  feed(created("「はい。」"));
  await flush();
  expect(sent).toStrictEqual([]);
});

test("何も聞こえない記号だけの応答は投稿する", async () => {
  const { feed, sent } = setup({ synthesize: async () => Buffer.alloc(0) });
  feed(created("---"));
  await flush();
  expect(sent).toStrictEqual(["---"]);
});

test("最初に失敗が出たら、残りの文を待たずに投稿する", async () => {
  const { feed, sent } = setup({
    synthesize: (text) => (text === "一。" ? Promise.resolve(null) : never()),
  });
  feed(delta("一。"));
  feed(delta("二。"));
  feed(created("一。二。"));
  await flush();
  expect(sent).toStrictEqual(["一。二。"]);
});

test("読み上げの結果が出なくても、後続の投稿は出る", async () => {
  const { feed, sent, poster } = setup({ play: never });
  feed(created("一。"));
  void poster.run(vcId, "100", (channel) => channel.send("後続"));
  await flush();
  expect(sent).toStrictEqual(["後続"]);
});

test("読めなかった応答は、後から来た投稿の後ろに並ぶ", async () => {
  const gate = Promise.withResolvers<boolean>();
  const { feed, sent, poster } = setup({ play: () => gate.promise });
  feed(created("一。"));
  void poster.run(vcId, "100", (channel) => channel.send("後続"));
  await flush();

  gate.resolve(false);
  await flush();
  expect(sent).toStrictEqual(["後続", "一。"]);
});

test("結果が出る前に stop した応答は投稿しない", async () => {
  const { feed, sent, speaker } = setup({ synthesize: never });
  feed(created("一。"));
  await flush();
  speaker.stop();
  await flush();
  expect(sent).toStrictEqual([]);
});

test("発音するものが無い文の後、途中で stop した応答は投稿しない", async () => {
  const { feed, sent, speaker, responder } = setup({
    synthesize: async () => Buffer.alloc(0),
  });
  feed(delta("」\n"));
  await flush();
  endReading(speaker, responder, true);
  feed(delta("一。"));
  feed(created("」\n一。"));
  await flush();
  expect(sent).toStrictEqual([]);
});

test("Ready 前に壊した接続の分は投稿し、後から Ready になった別の VC では読まない", async () => {
  const played: string[] = [];
  const ready = Promise.withResolvers<void>();
  let channelId = "100";
  let first = true;
  const logger = recordingLogger();
  const synthesis = Promise.withResolvers<Buffer>();
  const context = setup({
    synthesize: () => synthesis.promise,
    play: () => voice.play(Buffer.from("x")),
    channelId: () => voice.currentChannelId(),
  });
  const voice = createVoice({
    logger,
    userIds: [],
    subscribe: () => never() as never,
    onUtterance: () => {},
    onPlaybackEnded: (isReady) =>
      endReading(context.speaker, context.responder, isReady),
    createPlayer: () => ({
      play: async (pcm) => {
        played.push(pcm.toString());
        return true;
      },
      halt: () => {},
    }),
    userChannel: () => channelId,
    connect: (id) => ({
      state: { status: "connecting" },
      joinConfig: { channelId: id },
      on: () => {},
      receiver: { speaking: { on: () => {} } },
      destroy: () => {},
    }),
    waitReady: () => {
      if (first) {
        first = false;
        return ready.promise;
      }
      return Promise.resolve();
    },
    waitReconnect: never,
  });
  const joining = voice.join("u");
  await flush();
  context.feed(created("一。"));
  await flush();

  ready.reject(new Error("timeout"));
  expect(await joining).toBe("failed");
  channelId = "200";
  await voice.join("u");
  synthesis.resolve(Buffer.from("x"));
  await flush();

  expect(context.sent).toStrictEqual(["一。"]);
  expect(played).toStrictEqual([]);
});

test("mention は、投稿しなかった応答ではなく、次に投稿する応答に付ける", async () => {
  const { feed, sent, speakers } = setup();
  const correlationId = speakers.register(vcId, "u1");
  feed(created("一。", "m1", correlationId));
  feed(created("```\nコード\n```", "m2", correlationId));
  feed({
    type: "conversation.idle",
    conversation: { id: vcId },
    correlationId,
  } as unknown as ServerEvent);
  await flush();
  expect(sent).toStrictEqual(["<@u1>\n```\nコード\n```"]);
});

test("idle の後で投稿する応答にも mention を付ける", async () => {
  const gate = Promise.withResolvers<boolean>();
  const { feed, sent, speakers } = setup({ play: () => gate.promise });
  const correlationId = speakers.register(vcId, "u1");
  feed(created("一。", "m1", correlationId));
  feed({
    type: "conversation.idle",
    conversation: { id: vcId },
    correlationId,
  } as unknown as ServerEvent);
  await flush();
  gate.resolve(false);
  await flush();
  expect(sent).toStrictEqual(["<@u1>\n一。"]);
});

test("文の失敗の後に stop した応答は投稿する", async () => {
  const { feed, sent, speaker } = setup({
    synthesize: (text) => (text === "一。" ? Promise.resolve(null) : never()),
  });
  feed(delta("一。"));
  await flush();
  feed(delta("二。"));
  feed(created("一。二。"));
  await flush();
  speaker.stop();
  await flush();
  expect(sent).toStrictEqual(["一。二。"]);
});

test("遅れた投稿が throw したら ERROR を出し、unhandled rejection にしない", async () => {
  const logger = recordingLogger();
  const { linesOf } = logger;
  readAloudAndPost(
    {
      logger,
      speaker: { enqueue: async () => "failed", stop: () => {} },
      poster: {
        onEvent: () => {},
        defer: () => () => {
          throw new Error("post");
        },
      },
    },
    created("一。"),
    {
      sentences: ["一。"],
      voicevox,
      started: true,
      skipPost: true,
      results: [],
    },
  );
  await flush();
  expect(linesOf("error").length).toBe(1);
});
