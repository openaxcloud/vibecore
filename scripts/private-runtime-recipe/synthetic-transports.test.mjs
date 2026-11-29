import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { generateText, streamText } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { test } from 'vitest';
import { createOpenAI } from '@ai-sdk/openai';
import { HttpEmailProvider } from '../../services/api/src/email';
import { recipeManifests } from './manifests';
import { startSyntheticTransports } from './synthetic-transports.mjs';

test('the optional profile changes only the API pod, without exposing a service port or credentials', () => {
  const args = ['vc-private-0123456789abcdef', 'fixture', 'fixture', 'fixture', 'fixture'];
  for (const dynamic of [false, true]) {
    const normal = recipeManifests(...args, true, 'fixture', dynamic);
    const optional = recipeManifests(...args, true, 'fixture', dynamic, 'synthetic-transports');
    const clean = structuredClone(optional);
    for (const resource of clean) {
      if (resource.kind !== 'Deployment' || resource.metadata.name !== 'api') continue;
      assert.equal(resource.metadata.namespace, args[0]);
      if (!('template' in resource.spec)) throw Error('Expected API pod template');
      const containers = resource.spec.template.spec.containers;
      const sidecar = containers.pop();
      assert.equal(sidecar?.name, 'synthetic-transports');
      assert.equal(sidecar?.imagePullPolicy, 'Never');
      assert.equal(sidecar?.image, containers[0].image);
      for (const key of ['env', 'envFrom', 'ports', 'volumeMounts']) assert.ok(!(key in sidecar));
      const api = containers[0];
      if (!('env' in api)) throw Error('Missing API environment');
      const index = api.env.findIndex((e) => e.name === 'EMAIL_HTTP_ENDPOINT');
      assert.notEqual(index, -1);
      assert.deepEqual(api.env.splice(index, 1), [
        { name: 'EMAIL_HTTP_ENDPOINT', value: 'http://127.0.0.1:3189/mail' },
      ]);
    }
    assert.equal(
      clean.filter((resource) => resource.kind === 'Deployment' && resource.metadata.name === 'api').length,
      1,
    );
    assert.deepEqual(clean, normal);
  }
});

test('delivers through HttpEmailProvider and streams the synthetic rule through the OpenAI-compatible SDK used by the application', async () => {
  const server = startSyntheticTransports(0);
  try {
    await once(server, 'listening');
    const addr = server.address();
    assert.equal(addr.address, '127.0.0.1');
    const base = 'http://127.0.0.1:' + addr.port;
    const id = randomUUID();
    const to = id + '@example.test';
    const mail = { to, subject: 'Confirm registration', text: 'http://127.0.0.1:5173/verify?fixture=' + id };
    await new HttpEmailProvider(base + '/mail').send(mail);
    assert.deepEqual(await (await fetch(base + '/mail?to=' + to)).json(), { text: mail.text });
    assert.equal((await fetch(base + '/mail?to=absent@example.test')).status, 404);
    assert.equal(
      (await fetch(base + '/mail', { method: 'POST', body: JSON.stringify({ ...mail, to: 'outside@example.org' }) }))
        .status,
      400,
    );
    assert.equal((await fetch(base + '/api/chat', { method: 'POST' })).status, 404);
    assert.equal((await (await fetch(base + '/v1/models')).json()).data[0].id, 'recipe-calculator');
    const result = streamText({
      model: createOpenAI({ baseURL: base + '/v1', apiKey: 'unused-fixture' })('recipe-calculator'),
      prompt: 'Build a Node calculator for version ' + id + ' using factor 7.',
      maxRetries: 0,
    });
    let text = '';
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') text += part.textDelta;
    }
    assert.ok(
      text.includes(
        '<boltAction type="file" filePath="rule.json">' + JSON.stringify({ version: id, factor: 7 }) + '</boltAction>',
      ),
    );
    assert.equal(await result.finishReason, 'stop');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test('answers Anthropic Messages preflight and streams the Free signup build model', async () => {
  const server = startSyntheticTransports(0);
  try {
    await once(server, 'listening');
    const provider = createAnthropic({
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      apiKey: 'unused-fixture',
    });
    const model = provider('claude-opus-5');
    const probe = await generateText({ model, prompt: 'ping', maxRetries: 0 });
    assert.equal(probe.text, 'OK');
    const id = randomUUID();
    const stream = streamText({
      model,
      prompt: 'Build a Node calculator for version ' + id + ' using factor 2.',
      maxRetries: 0,
    });
    let text = '';
    for await (const part of stream.fullStream) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'text-delta') text += part.textDelta;
    }
    assert.ok(
      text.includes(
        '<boltAction type="file" filePath="rule.json">' + JSON.stringify({ version: id, factor: 2 }) + '</boltAction>',
      ),
    );
    assert.equal(await stream.finishReason, 'stop');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});
