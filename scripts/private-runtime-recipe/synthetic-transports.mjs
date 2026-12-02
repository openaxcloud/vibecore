import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const address = /^[a-z0-9-]{1,64}@example\.test$/;
const model = 'recipe-calculator';
const prompt =
  /Build a Node calculator for version ([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}) using factor ([1-9])\./;

async function jsonBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 256 * 1024) throw Error('Request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function calculatorArtifact(version, factor) {
  const files = {
    'server.cjs': `const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') return res.end('ready');
  if (url.pathname !== '/compute') return res.writeHead(404).end();
  const rule = JSON.parse(fs.readFileSync(path.join(__dirname, 'rule.json'), 'utf8'));
  res.writeHead(200, {'content-type':'application/json', 'cache-control':'no-store'});
  res.end(JSON.stringify({version:rule.version,result:Number(url.searchParams.get('a'))*rule.factor+Number(url.searchParams.get('b'))}));
}).listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0');`,
    'rule.json': JSON.stringify({ version, factor }),
    'package.json': JSON.stringify({
      name: 'recipe-calculator',
      version: '1.0.0',
      scripts: { start: 'node server.cjs', dev: 'node server.cjs' },
    }),
  };
  return (
    '<boltArtifact id="calculator" title="Calculator">' +
    Object.entries(files)
      .map(([name, content]) => `<boltAction type="file" filePath="${name}">${content}</boltAction>`)
      .join('') +
    '</boltArtifact>'
  );
}

// Free signup currently routes the default build through Anthropic Messages (Power).
function anthropicReply(res, body, artifact) {
  const message = {
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 0 },
  };
  if (body.stream !== true) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(
      JSON.stringify({
        ...message,
        content: [{ type: 'text', text: artifact ?? 'OK' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  for (const event of [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: artifact } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ])
    res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
}

export function startSyntheticTransports(port = 3189) {
  const inbox = new Map();
  return createServer(async (req, res) => {
    const reply = (status, body) =>
      res
        .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify(body));
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '')) return reply(400, {});
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') return reply(200, { ok: true });
      if (req.method === 'POST' && url.pathname === '/mail') {
        const { to, text } = await jsonBody(req);
        if (typeof to !== 'string' || !address.test(to) || typeof text !== 'string' || !text) return reply(400, {});
        if (!inbox.has(to) && inbox.size >= 16) return reply(409, {});
        inbox.set(to, text);
        return reply(202, {});
      }
      if (req.method === 'GET' && url.pathname === '/mail') {
        const to = url.searchParams.get('to');
        return inbox.has(to) ? reply(200, { text: inbox.get(to) }) : reply(404, {});
      }
      if (req.method === 'GET' && url.pathname === '/v1/models')
        return reply(200, { object: 'list', data: [{ id: model, object: 'model', owned_by: 'recipe' }] });
      const messages = url.pathname === '/v1/messages';
      if (req.method !== 'POST' || (!messages && url.pathname !== '/v1/chat/completions')) return reply(404, {});
      const body = await jsonBody(req);
      const last = body.messages?.findLast((m) => m.role === 'user');
      const content = Array.isArray(last?.content)
        ? last.content
            .filter((p) => p.type === 'text')
            .map((p) => p.text)
            .join('\n')
        : last?.content;
      const match = typeof content === 'string' && content.match(prompt);
      if (messages) {
        if (body.model !== 'claude-opus-5' || (body.stream === true && !match)) return reply(422, {});
        return anthropicReply(res, body, match ? calculatorArtifact(match[1], Number(match[2])) : undefined);
      }
      if (body.model !== model || body.stream !== true || !match) return reply(422, {});
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      for (const [delta, finish_reason] of [
        [{ role: 'assistant', content: calculatorArtifact(match[1], Number(match[2])) }, null],
        [{}, 'stop'],
      ]) {
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'fixture',
              object: 'chat.completion.chunk',
              created: 1,
              model,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n',
        );
      }
      res.end('data: [DONE]\n\n');
    } catch {
      reply(400, {});
    }
  }).listen(port, '127.0.0.1');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startSyntheticTransports();
