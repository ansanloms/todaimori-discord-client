import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { prepareFiles } from "./files.ts";
import type { IncomingAttachment } from "../discord/messages.ts";

const attachment = (
  values: Partial<IncomingAttachment> = {},
): IncomingAttachment => ({
  name: "a.png",
  contentType: "image/png",
  size: 100,
  url: "https://cdn.test/a",
  ...values,
});

// url ごとの応答を差し替えられる fetch。呼び出した url を calls に残す。
function setupFetch(
  replies: Record<string, () => Promise<Response> | Response>,
) {
  const calls: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const reply = replies[url];
    if (reply === undefined) {
      throw new Error(`想定外の url: ${url}`);
    }
    return reply();
  }) as typeof fetch;
  return { calls, fetchFn };
}

const image = (
  width: number,
  height: number,
  format: "jpeg" | "png" | "gif" | "webp" = "png",
) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 30, b: 30 },
    },
  })
    [format]()
    .toBuffer();

const ok = (bytes: Uint8Array) => () => new Response(bytes, { status: 200 });

test("対応外の種別と contentType が null の添付は取得せず落とす", async () => {
  const { calls, fetchFn } = setupFetch({});

  const result = await prepareFiles(
    [
      attachment({ name: "a.heic", contentType: "image/heic" }),
      attachment({ name: "b.mp4", contentType: "video/mp4" }),
      attachment({ name: "c", contentType: null }),
    ],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.deepEqual(result.files, []);
  assert.deepEqual(
    result.dropped.map((d) => [d.name, d.reason]),
    [
      ["a.heic", "対応していない種別"],
      ["b.mp4", "対応していない種別"],
      ["c", "対応していない種別"],
    ],
  );
  assert.equal(calls.length, 0);
});

test("charset 等のパラメータが付いた種別と大文字の種別を受ける", async () => {
  const bytes = await image(10, 10);
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "Image/PNG; charset=binary" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.equal(result.dropped.length, 0);
  assert.equal(result.files[0]?.mediaType, "image/png");
});

test("小さい画像は元のバイト列のまま返る", async () => {
  const bytes = await image(50, 40, "jpeg");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/jpeg" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.deepEqual(result.files, [
    { mediaType: "image/jpeg", data: bytes.toString("base64") },
  ]);
});

test("長辺が上限を超える画像は上限以内に縮み、縦横比を保つ", async () => {
  const bytes = await image(5000, 2500);
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles([attachment()], {
    fetch: fetchFn,
    timeoutMs: 1000,
  });

  assert.equal(result.files.length, 1);
  const out = result.files[0]!;
  assert.equal(out.mediaType, "image/png");
  const meta = await sharp(Buffer.from(out.data, "base64")).metadata();
  assert.equal(meta.width, 2576);
  assert.equal(meta.height, 1288);
});

test("縦長の画像も長辺で縮む", async () => {
  const bytes = await image(1000, 4000, "webp");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/webp" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  const out = result.files[0]!;
  assert.equal(out.mediaType, "image/webp");
  const meta = await sharp(Buffer.from(out.data, "base64")).metadata();
  assert.equal(meta.width, 644);
  assert.equal(meta.height, 2576);
});

test("EXIF の向きを適用した寸法で長辺を測り、縮小時は向きを適用する", async () => {
  // 3000x1000 で orientation 6 (90 度回転) は、見た目 1000x3000。
  const bytes = await sharp({
    create: {
      width: 3000,
      height: 1000,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/jpeg" })],
    { fetch: fetchFn, timeoutMs: 1000, limits: { maxImageEdge: 2000 } },
  );

  const meta = await sharp(
    Buffer.from(result.files[0]!.data, "base64"),
  ).metadata();
  assert.equal(meta.width, 667);
  assert.equal(meta.height, 2000);
});

test("縮小が要るとき、GIF は PNG になる", async () => {
  const bytes = await image(3000, 1000, "gif");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/gif" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  const out = result.files[0]!;
  assert.equal(out.mediaType, "image/png");
  const meta = await sharp(Buffer.from(out.data, "base64")).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 2576);
});

test("申告と中身の形式が違う画像は、検出した形式の mediaType で元のバイト列のまま返る", async () => {
  const bytes = await image(50, 40, "jpeg");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles([attachment()], {
    fetch: fetchFn,
    timeoutMs: 1000,
  });

  assert.deepEqual(result.files, [
    { mediaType: "image/jpeg", data: bytes.toString("base64") },
  ]);
});

test("申告が対応する画像でも、中身が 4 種別以外なら落とす", async () => {
  const bytes = await sharp({
    create: {
      width: 20,
      height: 20,
      channels: 3,
      background: { r: 1, g: 2, b: 3 },
    },
  })
    .tiff()
    .toBuffer();
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles([attachment()], {
    fetch: fetchFn,
    timeoutMs: 1000,
  });

  assert.deepEqual(result.files, []);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["中身が対応していない形式"],
  );
});

test("申告の size が取得の上限を超えるものは fetch を呼ばずに落とす", async () => {
  const { calls, fetchFn } = setupFetch({});

  const result = await prepareFiles([attachment({ size: 1000 })], {
    fetch: fetchFn,
    timeoutMs: 1000,
    limits: { maxFetchBytes: 999 },
  });

  assert.equal(calls.length, 0);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["大きすぎる"],
  );
});

test("取得したバイト数が上限を超えるものは、申告が小さくても落とす", async () => {
  const bytes = await image(100, 100);
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles([attachment({ size: 1 })], {
    fetch: fetchFn,
    timeoutMs: 1000,
    limits: { maxFetchBytes: bytes.length - 1 },
  });

  assert.deepEqual(result.files, []);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["大きすぎる"],
  );
});

test("Content-Length が上限を超える応答は body を読まずに落とす", async () => {
  let pulled = false;
  let canceled = false;
  // highWaterMark 0 にして、読まれるまで pull されないようにする。
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        pulled = true;
      },
      cancel() {
        canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const { fetchFn } = setupFetch({
    "https://cdn.test/a": () =>
      new Response(body, {
        status: 200,
        headers: { "content-length": "1000" },
      }),
  });

  const result = await prepareFiles([attachment({ size: 1 })], {
    fetch: fetchFn,
    timeoutMs: 1000,
    limits: { maxFetchBytes: 999 },
  });

  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["大きすぎる"],
  );
  assert.equal(pulled, false);
  assert.equal(canceled, true);
});

test("Content-Length が無く body が上限を超える応答は途中で落とし、stream を cancel する", async () => {
  let sent = 0;
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1;
      controller.enqueue(new Uint8Array(10));
    },
    cancel() {
      canceled = true;
    },
  });
  const { fetchFn } = setupFetch({
    "https://cdn.test/a": () => new Response(body, { status: 200 }),
  });

  const result = await prepareFiles([attachment({ size: 1 })], {
    fetch: fetchFn,
    timeoutMs: 1000,
    limits: { maxFetchBytes: 25 },
  });

  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["大きすぎる"],
  );
  assert.equal(canceled, true);
  // 無限に出る stream を読み切っていない。
  assert.ok(sent < 10);
});

test("200 以外の応答は body を cancel して落とす", async () => {
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      canceled = true;
    },
  });
  const { fetchFn } = setupFetch({
    "https://cdn.test/a": () => new Response(body, { status: 500 }),
  });

  const result = await prepareFiles([attachment()], {
    fetch: fetchFn,
    timeoutMs: 1000,
  });

  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["取得に失敗した"],
  );
  assert.equal(canceled, true);
});

test("200 以外・例外・画像として読めないバイト列を落とし、次の添付は処理する", async () => {
  const good = await image(10, 10);
  const { fetchFn } = setupFetch({
    "https://cdn.test/404": () => new Response("no", { status: 404 }),
    "https://cdn.test/throw": () => {
      throw new TypeError("fetch failed");
    },
    "https://cdn.test/broken": ok(new TextEncoder().encode("画像ではない")),
    "https://cdn.test/good": ok(good),
  });

  const result = await prepareFiles(
    [
      attachment({ name: "404", url: "https://cdn.test/404" }),
      attachment({ name: "throw", url: "https://cdn.test/throw" }),
      attachment({ name: "broken", url: "https://cdn.test/broken" }),
      attachment({ name: "good", url: "https://cdn.test/good" }),
    ],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.equal(result.files.length, 1);
  assert.deepEqual(
    result.dropped.map((d) => [d.name, d.reason]),
    [
      ["404", "取得に失敗した"],
      ["throw", "取得に失敗した"],
      ["broken", "画像として読めない"],
    ],
  );
});

test("長辺も base64 後の長さも上限ちょうどの画像は、再エンコードせず元のバイト列で返る", async () => {
  // GIF は再エンコードすると PNG になるので、元のバイト列のまま返ったかを種別で見分けられる。
  const bytes = await image(100, 60, "gif");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/gif" })],
    {
      fetch: fetchFn,
      timeoutMs: 1000,
      limits: {
        maxImageEdge: 100,
        maxImageBase64Length: Math.ceil(bytes.length / 3) * 4,
      },
    },
  );

  assert.deepEqual(result.files, [
    { mediaType: "image/gif", data: bytes.toString("base64") },
  ]);
});

test("縮小は上限より小さい画像を拡大しない", async () => {
  // 雑音入りの小さい JPEG。base64 後の上限は超えるが、長辺は上限に収まる。
  const raw = Buffer.alloc(40 * 30 * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 7919) % 256;
  }
  const bytes = await sharp(raw, {
    raw: { width: 40, height: 30, channels: 3 },
  })
    .jpeg({ quality: 100 })
    .toBuffer();
  // 前提: 入力の base64 が上限を超え、縮小の経路を通る。
  assert.ok(bytes.toString("base64").length > 2000);
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ contentType: "image/jpeg" })],
    {
      fetch: fetchFn,
      timeoutMs: 1000,
      limits: { maxImageBase64Length: 2000 },
    },
  );

  assert.equal(result.dropped.length, 0);
  assert.equal(result.files.length, 1);
  const meta = await sharp(
    Buffer.from(result.files[0]?.data ?? "", "base64"),
  ).metadata();
  assert.equal(meta.width, 40);
});

test("縮めた後の base64 の長さが上限ちょうどなら残す", async () => {
  const bytes = await image(200, 100);
  const edge = { maxImageEdge: 100 };
  const first = await prepareFiles([attachment()], {
    fetch: setupFetch({ "https://cdn.test/a": ok(bytes) }).fetchFn,
    timeoutMs: 1000,
    limits: edge,
  });
  const data = first.files[0]?.data ?? "";
  assert.ok(data.length > 0);

  const second = await prepareFiles([attachment()], {
    fetch: setupFetch({ "https://cdn.test/a": ok(bytes) }).fetchFn,
    timeoutMs: 1000,
    limits: { ...edge, maxImageBase64Length: data.length },
  });

  assert.deepEqual(second.dropped, []);
  assert.equal(second.files[0]?.data, data);
});

test("取得の上限ちょうどの PDF は、申告・Content-Length・body のどれでも落とさない", async () => {
  const n = 40;
  const bytes = new Uint8Array(n).fill(65);
  bytes.set(new TextEncoder().encode("%PDF-"));
  const { fetchFn } = setupFetch({
    "https://cdn.test/a": () =>
      new Response(bytes, {
        status: 200,
        headers: { "content-length": String(n) },
      }),
  });

  const result = await prepareFiles(
    [attachment({ contentType: "application/pdf", size: n })],
    { fetch: fetchFn, timeoutMs: 1000, limits: { maxFetchBytes: n } },
  );

  assert.equal(result.files.length, 1);
  assert.deepEqual(result.dropped, []);
});

test("合計がちょうど上限なら、どちらの添付も送る", async () => {
  const pdf = (n: number) => {
    const bytes = new Uint8Array(n).fill(65);
    bytes.set(new TextEncoder().encode("%PDF-"));
    return bytes;
  };
  const { fetchFn } = setupFetch({
    "https://cdn.test/1": ok(pdf(30)),
    "https://cdn.test/2": ok(pdf(30)),
  });

  const result = await prepareFiles(
    [
      attachment({ url: "https://cdn.test/1", contentType: "application/pdf" }),
      attachment({ url: "https://cdn.test/2", contentType: "application/pdf" }),
    ],
    { fetch: fetchFn, timeoutMs: 1000, limits: { maxTotalBase64Length: 80 } },
  );

  assert.equal(result.files.length, 2);
  assert.deepEqual(result.dropped, []);
});

test("縮小しても base64 後の上限を超える画像は落とす", async () => {
  const bytes = await image(200, 200);
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles([attachment()], {
    fetch: fetchFn,
    timeoutMs: 1000,
    limits: { maxImageBase64Length: 100 },
  });

  assert.deepEqual(result.files, []);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["縮小しても大きい"],
  );
});

test("予算を超える添付は落とし、後ろの小さい添付は送る", async () => {
  const pdf = (n: number) => {
    const bytes = new Uint8Array(n).fill(65);
    bytes.set(new TextEncoder().encode("%PDF-"));
    return bytes;
  };
  const { fetchFn } = setupFetch({
    "https://cdn.test/1": ok(pdf(30)),
    "https://cdn.test/2": ok(pdf(30)),
    "https://cdn.test/3": ok(pdf(5)),
  });
  const pdfAttachment = (n: string) =>
    attachment({
      name: n,
      contentType: "application/pdf",
      url: `https://cdn.test/${n}`,
    });

  // 30 バイトは base64 で 40 文字。予算 50 なら 1 件目だけが入り、5 バイト (8 文字) は入る。
  const result = await prepareFiles(
    [pdfAttachment("1"), pdfAttachment("2"), pdfAttachment("3")],
    { fetch: fetchFn, timeoutMs: 1000, limits: { maxTotalBase64Length: 50 } },
  );

  assert.equal(result.files.length, 2);
  assert.deepEqual(
    result.dropped.map((d) => [d.name, d.reason]),
    [["2", "合計サイズの上限を超える"]],
  );
});

test("申告が PDF で中身が PDF でないものは落とす", async () => {
  const bytes = new TextEncoder().encode("<html>not a pdf</html>");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ name: "a.pdf", contentType: "application/pdf" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.deepEqual(result.files, []);
  assert.deepEqual(
    result.dropped.map((d) => d.reason),
    ["中身が対応していない形式"],
  );
});

test("PDF のヘッダの前に余分なバイトがあっても送る", async () => {
  const bytes = new TextEncoder().encode("\uFEFF\r\n%PDF-1.7 本体");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ name: "a.pdf", contentType: "application/pdf" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.equal(result.files.length, 1);
  assert.deepEqual(result.dropped, []);
});

test("PDF は加工せず base64 にする", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.7 本体");
  const { fetchFn } = setupFetch({ "https://cdn.test/a": ok(bytes) });

  const result = await prepareFiles(
    [attachment({ name: "a.pdf", contentType: "application/pdf" })],
    { fetch: fetchFn, timeoutMs: 1000 },
  );

  assert.deepEqual(result.files, [
    {
      mediaType: "application/pdf",
      data: Buffer.from(bytes).toString("base64"),
    },
  ]);
});
