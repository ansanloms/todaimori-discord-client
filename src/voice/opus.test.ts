import assert from "node:assert/strict";
import { test } from "node:test";
import OpusScript from "opusscript";
import { decodeOpus } from "./opus.ts";

test("960 サンプルの Opus パケットは 1920 バイトの PCM に復号される", () => {
  const encoder = new OpusScript(48000, 1, OpusScript.Application.AUDIO);
  try {
    const packet = encoder.encode(Buffer.alloc(1920), 960);
    const pcm = decodeOpus([packet, packet]);
    assert.equal(pcm.length, 3840);
  } finally {
    encoder.delete();
  }
});
