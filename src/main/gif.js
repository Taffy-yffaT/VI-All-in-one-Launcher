'use strict';
/**
 * Minimal GIF reader.
 *
 * Chromium's `nativeImage` decodes JPEG, PNG, WebP and BMP but **not** GIF, and
 * a fair number of Wallpaper Engine projects ship `preview.gif` instead of
 * `preview.jpg` (animated thumbnails). Without this, those wallpapers would fall
 * back to the default pink shell instead of their own palette.
 *
 * We only ever need a single frame to build a colour histogram, so this decodes
 * the first image descriptor and stops: no animation handling, no de-interlace
 * output beyond row ordering, no frame compositing.
 */

const MAX_PIXELS = 4 * 1024 * 1024; // 2048x2048, plenty for a thumbnail

function readHeader(buffer) {
  if (!buffer || buffer.length < 13) return null;
  const sig = String.fromCharCode(buffer[0], buffer[1], buffer[2], buffer[3], buffer[4], buffer[5]);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  return {
    width: buffer.readUInt16LE(6),
    height: buffer.readUInt16LE(8),
    packed: buffer[10],
    backgroundIndex: buffer[11],
  };
}

function readPalette(buffer, offset, size) {
  const palette = new Uint8Array(size * 3);
  const end = Math.min(buffer.length, offset + size * 3);
  palette.set(buffer.subarray(offset, end));
  return palette;
}

/** Expand LZW data (already concatenated across sub-blocks) into colour indices. */
function lzwDecode(data, minCodeSize, expected) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const out = new Uint8Array(expected);
  let written = 0;

  let prefix = new Int32Array(4096);
  let suffix = new Uint8Array(4096);
  let stack = new Uint8Array(4097);
  for (let i = 0; i < clearCode; i += 1) {
    prefix[i] = -1;
    suffix[i] = i;
  }

  let codeSize = minCodeSize + 1;
  let next = endCode + 1;
  let prev = -1;
  let bitPos = 0;
  const totalBits = data.length * 8;

  while (bitPos + codeSize <= totalBits && written < expected) {
    // Little-endian bit packing: codes are stored LSB-first.
    let code = 0;
    for (let i = 0; i < codeSize; i += 1) {
      const bit = bitPos + i;
      if (data[bit >> 3] & (1 << (bit & 7))) code |= 1 << i;
    }
    bitPos += codeSize;

    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      next = endCode + 1;
      prev = -1;
      continue;
    }
    if (code === endCode) break;

    let cur = code;
    if (code >= next) {
      if (prev < 0) break;
      // KwKwK case: the code reuses the entry being defined.
      let sp = 0;
      stack[sp++] = suffix[prev];
      let p = prev;
      while (p >= 0) {
        stack[sp++] = suffix[p];
        p = prefix[p];
      }
      while (sp > 0 && written < expected) out[written++] = stack[--sp];
      cur = prev;
    }

    let sp = 0;
    let p = cur;
    while (p >= 0 && sp < 4096) {
      stack[sp++] = suffix[p];
      p = prefix[p];
    }
    while (sp > 0 && written < expected) out[written++] = stack[--sp];

    if (prev >= 0 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = suffix[cur];
      next += 1;
      if (next === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    prev = code;
  }
  return out;
}

function readSubBlocks(buffer, offset) {
  const chunks = [];
  let cursor = offset;
  let total = 0;
  while (cursor < buffer.length) {
    const size = buffer[cursor];
    cursor += 1;
    if (size === 0) break;
    const end = Math.min(buffer.length, cursor + size);
    chunks.push(buffer.subarray(cursor, end));
    total += end - cursor;
    cursor = end;
  }
  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.length;
  }
  return { data: merged, offset: cursor };
}

const INTERLACE_PASSES = [
  { start: 0, step: 8 },
  { start: 4, step: 8 },
  { start: 2, step: 4 },
  { start: 1, step: 2 },
];

/**
 * Decode the first frame of a GIF into RGBA pixels.
 * Returns `{ width, height, data }` with `data` as RGBA, or null.
 */
function readGifFrame(buffer) {
  const header = readHeader(buffer);
  if (!header || !header.width || !header.height) return null;
  if (header.width * header.height > MAX_PIXELS) return null;

  let cursor = 13;
  let globalPalette = null;
  if (header.packed & 0x80) {
    const size = 1 << ((header.packed & 0x07) + 1);
    globalPalette = readPalette(buffer, cursor, size);
    cursor += size * 3;
  }

  let transparentIndex = -1;
  while (cursor < buffer.length) {
    const marker = buffer[cursor];
    cursor += 1;

    if (marker === 0x3b) break; // trailer

    if (marker === 0x21) {
      const label = buffer[cursor];
      cursor += 1;
      if (label === 0xf9) {
        const size = buffer[cursor];
        const packed = buffer[cursor + 1];
        if (packed & 0x01) transparentIndex = buffer[cursor + 4];
        cursor += 1 + size;
        // Block terminator of the GCE.
        if (buffer[cursor] === 0x00) cursor += 1;
        continue;
      }
      const skipped = readSubBlocks(buffer, cursor);
      cursor = skipped.offset;
      continue;
    }

    if (marker !== 0x2c) return null; // unknown block: give up

    // Image descriptor.
    if (cursor + 9 > buffer.length) return null;
    const left = buffer.readUInt16LE(cursor);
    const top = buffer.readUInt16LE(cursor + 2);
    const width = buffer.readUInt16LE(cursor + 4);
    const height = buffer.readUInt16LE(cursor + 6);
    const packed = buffer[cursor + 8];
    cursor += 9;
    if (!width || !height) return null;
    if (width * height > MAX_PIXELS) return null;

    let palette = globalPalette;
    if (packed & 0x80) {
      const size = 1 << ((packed & 0x07) + 1);
      palette = readPalette(buffer, cursor, size);
      cursor += size * 3;
    }
    if (!palette) return null;

    const interlaced = Boolean(packed & 0x40);
    const minCodeSize = buffer[cursor];
    cursor += 1;
    const blocks = readSubBlocks(buffer, cursor);
    cursor = blocks.offset;

    const indices = lzwDecode(blocks.data, minCodeSize, width * height);
    const data = new Uint8Array(width * height * 4);
    const rowOrder = [];
    if (interlaced) {
      for (const pass of INTERLACE_PASSES) {
        for (let y = pass.start; y < height; y += pass.step) rowOrder.push(y);
      }
    } else {
      for (let y = 0; y < height; y += 1) rowOrder.push(y);
    }

    for (let row = 0; row < height; row += 1) {
      const y = rowOrder[row];
      if (y >= height) continue;
      for (let x = 0; x < width; x += 1) {
        const index = indices[row * width + x];
        if (index === transparentIndex) continue;
        const at = (y * width + x) * 4;
        const p = index * 3;
        data[at] = palette[p] || 0;
        data[at + 1] = palette[p + 1] || 0;
        data[at + 2] = palette[p + 2] || 0;
        data[at + 3] = 255;
      }
    }

    // The canvas offset is irrelevant for palette extraction: we only need the
    // colour distribution, not the composited layout.
    void left;
    void top;
    return { width, height, data };
  }
  return null;
}

/** True when the buffer looks like a GIF (used to skip the nativeImage path). */
function isGifBuffer(buffer) {
  return Boolean(buffer && buffer.length > 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46);
}

module.exports = { readGifFrame, isGifBuffer };
