import { expect, test } from "bun:test";
import type { ServerEvent } from "../server/events.ts";
import { createSpeakers } from "./speakers.ts";

const event = (type: string, id: string, correlationId?: string) =>
  ({
    type,
    conversation: { id, config: { model: "m", effort: "e" } },
    ...(correlationId === undefined ? {} : { correlationId }),
  }) as unknown as ServerEvent;

test("createSpeakers: 登録した宛先を correlationId で引く", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  expect(a).not.toBe(b);
  expect(speakers.take(a)).toBe("u1");
  expect(speakers.take(b)).toBe("u2");
});

test("createSpeakers: correlationId が無い・未登録なら undefined を返す", () => {
  const speakers = createSpeakers();
  speakers.register("d:1", "u1");

  expect(speakers.take(undefined)).toBe(undefined);
  expect(speakers.take("unknown")).toBe(undefined);
});

test("createSpeakers: correlationId 付きの conversation.idle でその分だけ消える", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  speakers.onEvent(event("conversation.running", "d:1", a));

  speakers.onEvent(event("conversation.idle", "d:1", a));
  expect(speakers.take(a)).toBe(undefined);
  expect(speakers.take(b)).toBe("u2");
});

test("createSpeakers: correlationId の無い idle は何も消さない", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");

  speakers.onEvent(event("conversation.idle", "d:1"));
  speakers.onEvent(event("conversation.idle", "d:1", "unknown"));

  expect(speakers.take(a)).toBe("u1");
});

test("createSpeakers: cancel はその 1 件だけを取り除き、繰り返しても何もしない", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  speakers.cancel(a);
  speakers.cancel(a);
  speakers.cancel("unknown");

  expect(speakers.take(a)).toBe(undefined);
  expect(speakers.take(b)).toBe("u2");
});

test("createSpeakers: take は最初の 1 回だけ宛先を返す", () => {
  const speakers = createSpeakers();
  const a = speakers.register("d:1", "u1");
  const b = speakers.register("d:1", "u2");

  expect(speakers.take(a)).toBe("u1");
  expect(speakers.take(a)).toBe(undefined);
  expect(speakers.take(undefined)).toBe(undefined);
  expect(speakers.take("unknown")).toBe(undefined);
  expect(speakers.take(b)).toBe("u2");
});
