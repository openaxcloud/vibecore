const model = 'claude-haiku-4-5-20251001';
const contextTokens = 200_000;
const outputTokens = 8192;

function check(value: unknown): asserts value {
  if (!value) {
    throw Error('Qualification stopped');
  }
}

function fields(object: unknown, allowed: string[]): asserts object is Record<string, unknown> {
  check(
    object &&
      typeof object === 'object' &&
      !Array.isArray(object) &&
      Object.keys(object).every((key) => allowed.includes(key)),
  );
}

export function validateStream(
  source: ReadableStream<Uint8Array>,
  settle: (input: number, output: number) => Promise<void>,
) {
  let buffer = '',
    started = false,
    input = 0,
    output = 0,
    initialOutput = 0,
    finalUsage = false,
    stop = '';

  const decoder = new TextDecoder('utf-8', { fatal: true }),
    encoder = new TextEncoder();

  function tokens(value: unknown, max: number): asserts value is number {
    check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max);
  }

  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });

        let boundary;

        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          check(frame.length < 524288 && !stop);

          const lines = frame.split(/\r?\n/);
          const data = lines.filter((l) => l.startsWith('data:'));
          check(data.length === 1);

          const event = JSON.parse(data[0].slice(5));
          check(lines.every((l) => l.startsWith('data:') || l === 'event: ' + event.type));

          if (event.type === 'message_start') {
            check(!started && event.message.model === model);

            const usage = event.message.usage;
            fields(usage, ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);
            tokens(usage.input_tokens, contextTokens);
            tokens(usage.output_tokens, outputTokens);
            check((usage.cache_read_input_tokens ?? 0) === 0 && (usage.cache_creation_input_tokens ?? 0) === 0);
            input = usage.input_tokens;
            initialOutput = usage.output_tokens;
            started = true;
          } else if (event.type === 'message_delta') {
            check(started && !finalUsage && ['end_turn', 'max_tokens'].includes(event.delta.stop_reason));
            fields(event.usage, ['output_tokens']);
            tokens(event.usage.output_tokens, outputTokens);
            check(event.usage.output_tokens >= initialOutput);
            output = event.usage.output_tokens;
            finalUsage = true;
          } else if (event.type === 'message_stop') {
            check(finalUsage);
            stop = frame;
            continue;
          } else if (event.type !== 'ping') {
            check(
              started &&
                !finalUsage &&
                ['content_block_start', 'content_block_delta', 'content_block_stop'].includes(event.type),
            );

            if (event.type === 'content_block_start') {
              check(event.content_block.type === 'text');
            }

            if (event.type === 'content_block_delta') {
              check(event.delta.type === 'text_delta');
            }
          }

          controller.enqueue(encoder.encode(frame + '\n\n'));
        }
        check(buffer.length < 524288);
      },
      async flush(controller) {
        check(!decoder.decode() && !buffer.trim() && stop);
        await settle(input, output);
        controller.enqueue(encoder.encode(stop + '\n\n'));
      },
    }),
  );
}
