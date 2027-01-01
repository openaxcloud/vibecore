const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 4096;
const MAX_PIXELS = 8_000_000;
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/*
 * Only the selected binary document's existing base64 payload is accepted.
 * Bound allocation before atob, then check the container before browser decoding.
 */
export function preparePng(filePath: string, value: string): Blob | 'unsupported' | 'invalid' | 'limit' {
  if (!/\.png$/i.test(filePath)) {
    return 'unsupported';
  }

  if (value.length > 4 * Math.ceil(MAX_BYTES / 3)) {
    return 'limit';
  }

  let data: string;

  try {
    data = atob(value);
  } catch {
    return 'invalid';
  }

  if (data.length > MAX_BYTES) {
    return 'limit';
  }

  if (data.length < 45 || SIGNATURE.some((byte, index) => data.charCodeAt(index) !== byte)) {
    return 'invalid';
  }

  const bytes = Uint8Array.from(data, (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);

  if (view.getUint32(8) !== 13 || data.slice(12, 16) !== 'IHDR') {
    return 'invalid';
  }

  const width = view.getUint32(16);
  const height = view.getUint32(20);

  if (!width || !height) {
    return 'invalid';
  }

  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    return 'limit';
  }

  let compressedBytes = 0;
  let zlibHeader = 0;

  // A decoder may display truncated data. Require a complete, single-frame PNG.
  for (let offset = 33; offset + 12 <= data.length; ) {
    const size = view.getUint32(offset);
    const type = data.slice(offset + 4, offset + 8);
    offset += size + 12;

    if (offset > data.length || type === 'IHDR') {
      return 'invalid';
    }

    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      return 'unsupported';
    }

    if (type === 'IDAT' && size > 0) {
      // The two-byte zlib header can straddle consecutive IDAT chunks.
      const start = offset - size - 4;

      for (let i = 0; i < size && compressedBytes + i < 2; i++) {
        zlibHeader = (zlibHeader << 8) | bytes[start + i];
      }

      compressedBytes += size;
    }

    if (type === 'IEND') {
      // Deflate, at most 32 KiB window, no preset dictionary, valid FCHECK.
      const validHeader = (zlibHeader & 0x8f20) === 0x0800 && zlibHeader % 31 === 0;

      if (!validHeader || compressedBytes < 8 || size !== 0 || offset !== data.length) {
        return 'invalid';
      }

      return new Blob([bytes], { type: 'image/png' });
    }
  }

  return 'invalid';
}
