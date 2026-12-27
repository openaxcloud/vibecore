export function validateStream(
  source: ReadableStream<Uint8Array>,
  settle: (input: number, output: number) => Promise<void>,
): ReadableStream<Uint8Array>;
