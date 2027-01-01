const BINARY_SNIFF_BYTES = 8 * 1024;

// Keep a leading BOM in the decoded text so re-encoding preserves the exact bytes.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Return undefined for binary data, including malformed UTF-8 anywhere in the file. */
export function decodeTextBuffer(buffer: Buffer): string | undefined {
  if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return undefined;
  }

  try {
    return utf8.decode(buffer);
  } catch (error) {
    if (error instanceof TypeError) {
      return undefined;
    }

    throw error;
  }
}

export function isBinaryBuffer(buffer: Buffer): boolean {
  return decodeTextBuffer(buffer) === undefined;
}
