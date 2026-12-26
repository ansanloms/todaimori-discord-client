import { expect, test } from "bun:test";
import { encodeWav } from "./wav.ts";

test("44 バイトのヘッダに PCM を続ける", () => {
  const pcm = Buffer.from([1, 2, 3, 4]);
  const wav = encodeWav(pcm, 48000, 1);

  expect(wav.length).toBe(48);
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.readUInt32LE(4)).toBe(40);
  expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.toString("ascii", 12, 16)).toBe("fmt ");
  expect(wav.readUInt32LE(16)).toBe(16);
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(48000);
  expect(wav.readUInt32LE(28)).toBe(96000);
  expect(wav.readUInt16LE(32)).toBe(2);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.toString("ascii", 36, 40)).toBe("data");
  expect(wav.readUInt32LE(40)).toBe(4);
  expect([...wav.subarray(44)]).toStrictEqual([1, 2, 3, 4]);
});

test("チャンネル数が増えると byte rate と block align が増える", () => {
  const wav = encodeWav(Buffer.alloc(8), 48000, 2);

  expect(wav.readUInt16LE(22)).toBe(2);
  expect(wav.readUInt32LE(28)).toBe(192000);
  expect(wav.readUInt16LE(32)).toBe(4);
});
