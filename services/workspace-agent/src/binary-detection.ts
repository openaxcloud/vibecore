import { isUtf8 } from 'node:buffer';

const BINARY_SNIFF_BYTES = 8 * 1024;

export function isBinaryBuffer(buffer: Buffer): boolean {
  // Keep the existing NUL window, but validate every byte before decoding text.
  return buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0) || !isUtf8(buffer);
}
