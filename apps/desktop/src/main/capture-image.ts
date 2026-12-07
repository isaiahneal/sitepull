import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { loadCore } from './core.js';

const MAX_IMAGE_PIXELS = 100_000_000;
const MAX_IMAGE_DIMENSION = 32_768;
const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_SVG_BYTES = 5 * 1024 * 1024;

function dimensionsAreSafe(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_IMAGE_DIMENSION &&
    height <= MAX_IMAGE_DIMENSION &&
    width * height <= MAX_IMAGE_PIXELS
  );
}

async function readHeader(filePath: string): Promise<Buffer> {
  const fileStats = await stat(filePath);
  const length = Math.min(fileStats.size, MAX_HEADER_BYTES);
  const buffer = Buffer.alloc(length);
  const handle = await open(filePath, 'r');
  try {
    await handle.read(buffer, 0, length, 0);
  } finally {
    await handle.close();
  }
  return buffer;
}

function jpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  const startOfFrameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  let offset = 2;
  while (offset + 3 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (buffer[offset] === 0xff) offset += 1;
    const marker = buffer[offset];
    offset += 1;
    if (marker === undefined || marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= buffer.length) return null;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) return null;
    if (startOfFrameMarkers.has(marker)) {
      if (segmentLength < 7) return null;
      return {
        height: buffer.readUInt16BE(offset + 3),
        width: buffer.readUInt16BE(offset + 5),
      };
    }
    offset += segmentLength;
  }
  return null;
}

function webpDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (
    buffer.length < 30 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return null;
  }
  const kind = buffer.toString('ascii', 12, 16);
  if (kind === 'VP8X') {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
    };
  }
  if (kind === 'VP8 ' && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  if (kind === 'VP8L' && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21);
    return {
      width: 1 + (bits & 0x3fff),
      height: 1 + ((bits >>> 14) & 0x3fff),
    };
  }
  return null;
}

function svgIsSafe(source: string): boolean {
  if (!/<svg(?:\s|>)/iu.test(source.slice(0, 8_192))) return false;
  if ((source.match(/</gu) ?? []).length > 50_000) return false;
  if (
    /<!doctype|<!entity|<script|<foreignObject|<iframe|<object|<embed|<audio|<video|<link|<image|<use(?:\s|>)/iu.test(
      source,
    ) ||
    /\son[a-z][a-z0-9:_-]*\s*=/iu.test(source) ||
    /(?:javascript|vbscript)\s*:/iu.test(source) ||
    /@import/iu.test(source) ||
    /(?:href|xlink:href)\s*=\s*["'](?!#)[^"']*/iu.test(source)
  ) {
    return false;
  }
  for (const match of source.matchAll(/url\s*\(\s*["']?([^)'"\s]+)["']?\s*\)/giu)) {
    const target = match[1];
    if (
      target === undefined ||
      (!target.startsWith('#') && !/^data:image\/(?:png|gif|jpeg|webp);/iu.test(target))
    ) {
      return false;
    }
  }
  return true;
}

/** Rejects malformed or over-budget PNGs before Chromium is asked to decode them. */
export async function isCaptureScreenshotSafeToDecode(filePath: string): Promise<boolean> {
  const { isPngPixelCountWithinLimit, readPngIhdrDimensions } = await loadCore();
  const dimensions = await readPngIhdrDimensions(filePath);
  return dimensions !== null && isPngPixelCountWithinLimit(dimensions);
}

/** Validates captured image bytes independently from server-provided MIME metadata. */
export async function safeCaptureImageContentType(
  filePath: string,
  kind: 'screenshot' | 'image' | 'svg' | 'icon',
  declaredContentType: string | null,
): Promise<string | null> {
  if (kind === 'screenshot') {
    return (await isCaptureScreenshotSafeToDecode(filePath)) ? 'image/png' : null;
  }

  const svgExpected =
    kind === 'svg' ||
    path.extname(filePath).toLowerCase() === '.svg' ||
    declaredContentType?.split(';', 1)[0]?.trim().toLowerCase() === 'image/svg+xml';
  if (svgExpected) {
    const fileStats = await stat(filePath);
    if (!fileStats.isFile() || fileStats.size > MAX_SVG_BYTES) return null;
    const bytes = await readFile(filePath);
    let source: string;
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
    return svgIsSafe(source) ? 'image/svg+xml' : null;
  }

  const header = await readHeader(filePath);
  if (
    header.length >= 10 &&
    (header.toString('ascii', 0, 6) === 'GIF87a' || header.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return dimensionsAreSafe(header.readUInt16LE(6), header.readUInt16LE(8)) ? 'image/gif' : null;
  }
  const webp = webpDimensions(header);
  if (webp !== null) return dimensionsAreSafe(webp.width, webp.height) ? 'image/webp' : null;
  const jpeg = jpegDimensions(header);
  if (jpeg !== null) return dimensionsAreSafe(jpeg.width, jpeg.height) ? 'image/jpeg' : null;
  if (await isCaptureScreenshotSafeToDecode(filePath)) return 'image/png';
  return null;
}
