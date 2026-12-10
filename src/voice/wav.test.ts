import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "./wav.ts";

test("44 バイトのヘッダに PCM を続ける", () => {
  const pcm = Buffer.from([1, 2, 3, 4]);
  const wav = encodeWav(pcm, 48000, 1);

  assert.equal(wav.length, 48);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 40);
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.toString("ascii", 12, 16), "fmt ");
  assert.equal(wav.readUInt32LE(16), 16);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt32LE(28), 96000);
  assert.equal(wav.readUInt16LE(32), 2);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), 4);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
});

test("チャンネル数が増えると byte rate と block align が増える", () => {
  const wav = encodeWav(Buffer.alloc(8), 48000, 2);

  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(28), 192000);
  assert.equal(wav.readUInt16LE(32), 4);
});
