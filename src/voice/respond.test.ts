import { expect, test } from "bun:test";
import type { ServerEvent } from "../server/events.ts";
import type { VoicevoxSettings } from "../settings/load.ts";
import { conversationId } from "../settings/resolve.ts";
import { createResponder } from "./respond.ts";
import type { ResponderInput } from "./respond.ts";

const idPrefix = "p";
const channelId = "123";
const vcId = conversationId(idPrefix, {
  kind: "channel",
  channelId,
  voice: true,
});
const VOICEVOX: VoicevoxSettings = {
  speaker: 3,
  speedScale: null,
  pitchScale: null,
  intonationScale: null,
};

function created(id: string, text: string, message = "m1"): ServerEvent {
  return {
    type: "message.created",
    conversation: { id, config: {} },
    message: { id: message, text },
  } as unknown as ServerEvent;
}

function delta(id: string, text: string, message = "m1"): ServerEvent {
  return {
    type: "message.delta",
    conversation: { id, config: {} },
    message: { id: message },
    text,
  } as unknown as ServerEvent;
}

function other(type: string, id: string): ServerEvent {
  return {
    type,
    conversation: { id, config: {} },
  } as unknown as ServerEvent;
}

function setup() {
  const responder = createResponder();
  const feed = (event: ServerEvent, overrides: Partial<ResponderInput> = {}) =>
    responder.onEvent({
      event,
      ttsEnabled: true,
      channelId,
      idPrefix,
      response: true,
      voicevox: VOICEVOX,
      ...overrides,
    });
  return { responder, feed };
}

test("delta で完成した文を返し、created では読み直さず残りだけ返す", () => {
  const { feed } = setup();

  const first = feed(delta(vcId, "一です。二"));
  expect(first.sentences).toStrictEqual(["一です。"]);
  expect(first.started).toBe(true);
  expect(first.voicevox).toStrictEqual(VOICEVOX);

  const second = feed(delta(vcId, "です。三"));
  expect(second.sentences).toStrictEqual(["二です。"]);
  expect(second.started).toBe(false);

  const last = feed(created(vcId, "一です。二です。三です"));
  expect(last.sentences).toStrictEqual(["三"]);
});

test("delta が無い created は全文を返す", () => {
  const { feed } = setup();
  const result = feed(created(vcId, "一。二。"));
  expect(result.sentences).toStrictEqual(["一。", "二。"]);
  expect(result.started).toBe(true);
  expect(result.skipPost).toBe(false);
});

test("chat.response が false で積んだ文があれば、created の投稿を省く", () => {
  const { feed } = setup();
  feed(delta(vcId, "一。"), { response: false });
  const result = feed(created(vcId, "一。"), { response: false });
  expect(result.sentences).toStrictEqual([]);
  expect(result.skipPost).toBe(true);
});

test("delta なしの created も、chat.response が false なら投稿を省く", () => {
  const { feed } = setup();
  expect(feed(created(vcId, "一。"), { response: false }).skipPost).toBe(true);
});

test("積んだ文が 0 件なら、response が false でも投稿を省かない", () => {
  const { feed } = setup();
  feed(delta(vcId, "```\nコード"), { response: false });
  const result = feed(created(vcId, "```\nコード\n```"), { response: false });
  expect(result.sentences).toStrictEqual([]);
  expect(result.skipPost).toBe(false);
});

test("response が true なら、積んでも投稿を省かない", () => {
  const { feed } = setup();
  feed(delta(vcId, "一。"));
  expect(feed(created(vcId, "一。")).skipPost).toBe(false);
});

test("止めた message の以後の delta と残りは返さず、投稿の判定は積んだ数による", () => {
  const { responder, feed } = setup();
  feed(delta(vcId, "一。二"), { response: false });
  responder.stopped();

  expect(feed(delta(vcId, "。三。")).sentences).toStrictEqual([]);
  const result = feed(created(vcId, "一。二。三。"), { response: false });
  expect(result.sentences).toStrictEqual([]);
  expect(result.skipPost).toBe(true);
});

test("途中の delta から受け始めた message は、response が false でも投稿を省かない", () => {
  const { feed } = setup();
  feed(delta(vcId, "一。"), { channelId: null, response: false });
  feed(delta(vcId, "二。"), { response: false });
  const result = feed(created(vcId, "一。二。"), { response: false });
  expect(result.skipPost).toBe(false);
});

test("止めた後の別の message は読む", () => {
  const { responder, feed } = setup();
  feed(delta(vcId, "一。", "m1"));
  responder.stopped();

  const result = feed(delta(vcId, "二。", "m2"));
  expect(result.sentences).toStrictEqual(["二。"]);
});

test("VC の会話でない delta と created は対象外", () => {
  const { feed } = setup();
  for (const event of [delta("other", "一。"), created("other", "一。")]) {
    const result = feed(event, { response: false });
    expect(result.sentences).toStrictEqual([]);
    expect(result.skipPost).toBe(false);
  }
});

test("TTS 無効、bot が VC にいないときは対象外", () => {
  const { feed } = setup();
  expect(
    feed(delta(vcId, "一。"), { ttsEnabled: false }).sentences,
  ).toStrictEqual([]);
  expect(
    feed(delta(vcId, "一。"), { channelId: null, voicevox: null }).sentences,
  ).toStrictEqual([]);
});

test("voicevox は message の最初の delta の時点の値を使う", () => {
  const { feed } = setup();
  const later = { ...VOICEVOX, speaker: 8 };
  feed(delta(vcId, "一。"));
  const result = feed(delta(vcId, "二。"), { voicevox: later });
  expect(result.voicevox).toStrictEqual(VOICEVOX);
});

test("conversation.idle と failure で、溜めた状態を捨てる", () => {
  for (const type of ["conversation.idle", "failure"]) {
    const { feed } = setup();
    feed(delta(vcId, "途中"));
    feed(other(type, vcId));
    // 状態が無いので、created は delta なしとして全文を返す。
    expect(feed(created(vcId, "途中。")).sentences).toStrictEqual(["途中。"]);
  }
});

test("message.delta と message.created 以外は何もしない", () => {
  const { feed } = setup();
  const result = feed(other("conversation.running", vcId), {
    response: false,
  });
  expect(result.sentences).toStrictEqual([]);
  expect(result.skipPost).toBe(false);
});
