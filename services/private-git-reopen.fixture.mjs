// Wait until the ordinary API entry point has bound the reclaimed loopback port.
if (
  !process.send ||
  process.env.NODE_ENV !== 'test' ||
  process.env.API_HOST !== '127.0.0.1' ||
  !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname)
) {
  throw Error('fixture required');
}

await import('./api/src/server.ts');
process.send({ url: 'http://127.0.0.1:' + process.env.API_PORT });
