import sharp from "sharp";
import type { IncomingAttachment } from "../discord/messages.ts";

// 画像の長辺の上限 (px)。Claude 4.7 以降が API 側で縮小を始める閾値に合わせる。
const MAX_IMAGE_EDGE = 2_576;
// 画像 1 枚の base64 後の上限 (文字数)。Claude API の Vision が受ける 10 MB。
const MAX_IMAGE_BASE64_LENGTH = 10_000_000;
// 1 件ごとの取得の上限 (バイト)。申告の size と取得したバイト数の両方に使う。
const MAX_FETCH_BYTES = 25 * 1024 * 1024;
// 1 発言で送る base64 の文字数の累計の上限。server の body 上限 32 MiB から本文と JSON の分を引いた値。
const MAX_TOTAL_BASE64_LENGTH = 30 * 1024 * 1024;

export type PrepareLimits = {
  maxImageEdge: number;
  maxImageBase64Length: number;
  maxFetchBytes: number;
  maxTotalBase64Length: number;
};

const DEFAULT_LIMITS: PrepareLimits = {
  maxImageEdge: MAX_IMAGE_EDGE,
  maxImageBase64Length: MAX_IMAGE_BASE64_LENGTH,
  maxFetchBytes: MAX_FETCH_BYTES,
  maxTotalBase64Length: MAX_TOTAL_BASE64_LENGTH,
};

export type PreparedFile = { mediaType: string; data: string };
export type DroppedAttachment = {
  name: string;
  contentType: string | null;
  size: number;
  reason: string;
};
export type PreparedFiles = {
  files: PreparedFile[];
  dropped: DroppedAttachment[];
};

export type PrepareOptions = {
  fetch: typeof fetch;
  // 添付 1 件の取得ごとの打ち切り時間 (ミリ秒)。
  timeoutMs: number;
  // テストで上限を差し替えるための口。省くと既定値を使う。
  limits?: Partial<PrepareLimits>;
};

const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
const PDF_TYPE = "application/pdf";
// PDF のヘッダ。PDF は先頭付近にこれを持つ。
const PDF_HEADER = "%PDF-";
// PDF のヘッダを探す先頭のバイト数。先頭に余分なバイトが付いたファイルを落とさないために、先頭一致ではなくこの範囲の中を探す。
const PDF_HEADER_SEARCH_BYTES = 1_024;

// 3 バイトを 4 文字にする base64 の文字数。
const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

// contentType からパラメータを除き、小文字にする。
function normalizeType(contentType: string | null): string | null {
  if (contentType === null) {
    return null;
  }
  return contentType.split(";")[0]?.trim().toLowerCase() ?? null;
}

type Prepared = { mediaType: string; data: Buffer } | { reason: string };

// sharp が検出した形式から、送れる画像の mediaType への対応。
const DETECTED_TYPES: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

// 画像を、長辺が上限に収まり base64 後の上限にも収まる形にする。収まっていれば元のバイト列を返す。
// 形式は申告ではなく中身から検出する。
async function prepareImage(
  bytes: Buffer,
  limits: PrepareLimits,
): Promise<Prepared> {
  let width: number;
  let height: number;
  let mediaType: string | undefined;
  try {
    const metadata = await sharp(bytes).metadata();
    mediaType = Object.hasOwn(DETECTED_TYPES, metadata.format)
      ? DETECTED_TYPES[metadata.format]
      : undefined;
    // EXIF の向きを適用した後の寸法で長辺を測る。
    width = metadata.autoOrient.width;
    height = metadata.autoOrient.height;
  } catch {
    return { reason: "画像として読めない" };
  }
  if (mediaType === undefined) {
    return { reason: "中身が対応していない形式" };
  }

  if (
    Math.max(width, height) <= limits.maxImageEdge &&
    base64Length(bytes.length) <= limits.maxImageBase64Length
  ) {
    return { mediaType, data: bytes };
  }

  try {
    // 入力が GIF でも読むのは先頭フレームだけ (animated の既定は false)。
    const pipeline = sharp(bytes).autoOrient().resize({
      width: limits.maxImageEdge,
      height: limits.maxImageEdge,
      fit: "inside",
      withoutEnlargement: true,
    });
    let data: Buffer;
    let outType: string;
    if (mediaType === "image/jpeg") {
      data = await pipeline.jpeg().toBuffer();
      outType = "image/jpeg";
    } else if (mediaType === "image/webp") {
      data = await pipeline.webp().toBuffer();
      outType = "image/webp";
    } else {
      // PNG と GIF。GIF は先頭フレームの PNG にする。
      data = await pipeline.png().toBuffer();
      outType = "image/png";
    }
    if (base64Length(data.length) > limits.maxImageBase64Length) {
      return { reason: "縮小しても大きい" };
    }
    return { mediaType: outType, data };
  } catch {
    return { reason: "画像として読めない" };
  }
}

type Fetched = { bytes: Buffer } | { reason: string };

// 応答の body を、上限を超えない範囲で読む。超えたら読むのをやめて cancel する。
async function readBody(
  response: Response,
  maxBytes: number,
): Promise<Fetched> {
  const tooLarge = async (): Promise<Fetched> => {
    await response.body?.cancel().catch(() => {});
    return { reason: "大きすぎる" };
  };

  const header = response.headers.get("content-length");
  if (header !== null && /^\d+$/.test(header.trim())) {
    if (Number(header.trim()) > maxBytes) {
      return tooLarge();
    }
  }

  if (response.body === null) {
    return { bytes: Buffer.alloc(0) };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    received += value.length;
    if (received > maxBytes) {
      await reader.cancel().catch(() => {});
      return { reason: "大きすぎる" };
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks) };
}

// 添付のうち画像と PDF を取得し、server へ送る形にする。
// 例外は投げない。送れなかった添付は dropped に理由を付けて返す。
// 取得は 1 件ずつ順に行う。
export async function prepareFiles(
  attachments: IncomingAttachment[],
  options: PrepareOptions,
): Promise<PreparedFiles> {
  const limits: PrepareLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const files: PreparedFile[] = [];
  const dropped: DroppedAttachment[] = [];
  let total = 0;

  for (const attachment of attachments) {
    const drop = (reason: string) => {
      dropped.push({
        name: attachment.name,
        contentType: attachment.contentType,
        size: attachment.size,
        reason,
      });
    };

    const type = normalizeType(attachment.contentType);
    const isImage = type !== null && IMAGE_TYPES.has(type);
    if (type === null || (!isImage && type !== PDF_TYPE)) {
      drop("対応していない種別");
      continue;
    }

    if (attachment.size > limits.maxFetchBytes) {
      drop("大きすぎる");
      continue;
    }

    let fetched: Fetched;
    try {
      const response = await options.fetch(attachment.url, {
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      if (response.status !== 200) {
        // 接続を解放する。cancel の失敗は無視する。
        await response.body?.cancel().catch(() => {});
        drop("取得に失敗した");
        continue;
      }
      // 申告の size は信用しない。
      fetched = await readBody(response, limits.maxFetchBytes);
    } catch {
      drop("取得に失敗した");
      continue;
    }
    if ("reason" in fetched) {
      drop(fetched.reason);
      continue;
    }
    const bytes = fetched.bytes;

    let prepared: Prepared;
    if (isImage) {
      prepared = await prepareImage(bytes, limits);
    } else if (
      bytes
        .subarray(0, PDF_HEADER_SEARCH_BYTES)
        .includes(PDF_HEADER, 0, "latin1")
    ) {
      prepared = { mediaType: type, data: bytes };
    } else {
      prepared = { reason: "中身が対応していない形式" };
    }
    if ("reason" in prepared) {
      drop(prepared.reason);
      continue;
    }

    const length = base64Length(prepared.data.length);
    if (total + length > limits.maxTotalBase64Length) {
      drop("合計サイズの上限を超える");
      continue;
    }
    total += length;
    files.push({
      mediaType: prepared.mediaType,
      data: prepared.data.toString("base64"),
    });
  }

  return { files, dropped };
}
