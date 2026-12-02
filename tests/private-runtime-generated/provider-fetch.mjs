// Preload only in the opt-in web process. Never send credentials to the provider fixture.
import assert from 'node:assert/strict';
assert.equal(process.env.PRIVATE_RECIPE_GENERATED, '1');
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === 'https://api.anthropic.com' && url.pathname === '/v1/messages' && request.method === 'POST') {
    return request.text().then((body) =>
      localFetch('http://127.0.0.1:3189/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: request.signal,
        redirect: 'error',
      }),
    );
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw Error('External recipe fetch refused');
  return localFetch(request, { redirect: 'error' });
};
