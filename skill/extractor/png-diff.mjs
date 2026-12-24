/**
 * Zero-dependency PNG decoder, encoder, and pixel/region diff helper.
 * Supports 8-bit RGB (colorType 2) and RGBA (colorType 6) non-interlaced PNGs
 * produced by Playwright / Chromium screenshots.
 */

import { deflateSync, inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode an 8-bit RGB or RGBA PNG buffer into `{ width, height, data }` (RGBA Uint8Array).
 */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === "IHDR" && length >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || !idatChunks.length) {
    throw new Error("Incomplete PNG image data");
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw new Error("Truncated PNG IDAT stream");
  }

  const rgba = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + 1 + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      curRow[x] = recon;
    }

    const outBase = y * width * 4;
    if (bpp === 4) {
      rgba.set(curRow, outBase);
    } else {
      for (let x = 0; x < width; x++) {
        const s = x * 3;
        const d = outBase + x * 4;
        rgba[d] = curRow[s];
        rgba[d + 1] = curRow[s + 1];
        rgba[d + 2] = curRow[s + 2];
        rgba[d + 3] = 255;
      }
    }
    prevRow.set(curRow);
  }

  return { width, height, data: rgba };
}

function makeChunk(type, payload) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, payload]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, payload, crcBuf]);
}

/**
 * Encode an RGBA Uint8Array into a valid PNG buffer.
 */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const out = y * (stride + 1);
    raw[out] = 0; // filter None
    const srcStart = y * stride;
    raw.set(rgba.subarray(srcStart, srcStart + stride), out + 1);
  }

  const compressed = deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Compare two PNG buffers and return similarity, mismatch ratio, band breakdown,
 * and a highlighted diff PNG buffer.
 */
export function comparePngBuffers(refBuffer, localBuffer, options = {}) {
  const threshold = Number.isFinite(options.threshold) ? options.threshold : 24;
  const bandsCount = Number.isFinite(options.bands) && options.bands > 0 ? options.bands : 4;
  const ref = decodePng(refBuffer);
  const local = decodePng(localBuffer);

  const width = Math.min(ref.width, local.width);
  const height = Math.min(ref.height, local.height);
  const totalPixels = Math.max(1, width * height);
  const diffRgba = new Uint8Array(width * height * 4);

  const bandLabels = ["top", "upper-mid", "lower-mid", "bottom"];
  const bandStats = Array.from({ length: bandsCount }, (_, i) => ({
    band: bandLabels[i] || `band-${i + 1}`,
    total: 0,
    mismatched: 0,
  }));

  let mismatchedPixels = 0;

  for (let y = 0; y < height; y++) {
    const bandIdx = Math.min(bandsCount - 1, Math.floor((y * bandsCount) / height));
    const band = bandStats[bandIdx];
    for (let x = 0; x < width; x++) {
      const rIdx = (y * ref.width + x) * 4;
      const lIdx = (y * local.width + x) * 4;
      const dIdx = (y * width + x) * 4;

      const dr = Math.abs(ref.data[rIdx] - local.data[lIdx]);
      const dg = Math.abs(ref.data[rIdx + 1] - local.data[lIdx + 1]);
      const db = Math.abs(ref.data[rIdx + 2] - local.data[lIdx + 2]);
      const maxDelta = Math.max(dr, dg, db);

      band.total += 1;
      if (maxDelta > threshold) {
        mismatchedPixels += 1;
        band.mismatched += 1;
        diffRgba[dIdx] = 239;
        diffRgba[dIdx + 1] = 68;
        diffRgba[dIdx + 2] = 68;
        diffRgba[dIdx + 3] = 255;
      } else {
        // Dimmed local pixel so layout context stays visible behind red diff highlights
        diffRgba[dIdx] = Math.round(local.data[lIdx] * 0.35 + 255 * 0.65);
        diffRgba[dIdx + 1] = Math.round(local.data[lIdx + 1] * 0.35 + 255 * 0.65);
        diffRgba[dIdx + 2] = Math.round(local.data[lIdx + 2] * 0.35 + 255 * 0.65);
        diffRgba[dIdx + 3] = 255;
      }
    }
  }

  const mismatchPct = Number(((mismatchedPixels / totalPixels) * 100).toFixed(2));
  const similarityPct = Number((100 - mismatchPct).toFixed(2));
  const bands = bandStats.map((b) => ({
    band: b.band,
    mismatchPct: b.total ? Number(((b.mismatched / b.total) * 100).toFixed(2)) : 0,
  }));
  const worstBand = bands.reduce(
    (best, cur) => (cur.mismatchPct > best.mismatchPct ? cur : best),
    bands[0] || { band: "top", mismatchPct: 0 }
  );

  return {
    width,
    height,
    refDimensions: { width: ref.width, height: ref.height },
    localDimensions: { width: local.width, height: local.height },
    totalPixels,
    mismatchedPixels,
    mismatchPct,
    similarityPct,
    bands,
    worstBand,
    diffPng: encodePng(width, height, diffRgba),
  };
}
