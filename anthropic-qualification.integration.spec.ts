import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeAdapter } from '@vibecore/runtime-contract';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { buildAiGatewayApp } from './services/ai-gateway/src/app';
import { consumeQualificationTicket } from './services/ai-gateway/src/qualification-messages';
import type { Qualification } from '~/lib/.server/llm/anthropic-qualification';
import { routeQualificationSpend } from '~/lib/.server/qualification-ingress';
import { ActionRunner } from '~/lib/runtime/action-runner';
import { StreamingMessageParser, type ActionCallbackData } from '~/lib/runtime/message-parser';
import { action } from '~/routes/api.chat';

const api = vi.hoisted(() => vi.fn());
const quotaGate = vi.hoisted(() => vi.fn());
vi.mock('~/lib/enterprise-api.server', async (original) => ({
  ...(await original<typeof import('~/lib/enterprise-api.server')>()),
  apiRequest: api,
}));

const req = createRequire(import.meta.url);
const prismaReq = createRequire(req.resolve('prisma/package.json'));
const devReq = createRequire(prismaReq.resolve('@prisma/dev'));
const { PGlite: PGLITE } = devReq('@electric-sql/pglite');

let db: InstanceType<typeof PGLITE>;
let gatewayDb: Qualification['db'];

const amount = 240960;

let q: Qualification;
let fakeProvider: typeof fetch;

const calls: string[] = [];

const artifact =
  '<boltArtifact id="app" title="App"><boltAction type="file" filePath="index.html"><button>First</button></boltAction></boltArtifact>';

function reply(
  reason = 'end_turn',
  usage: Record<string, number> = { input_tokens: 5, output_tokens: 1 },
  text = artifact,
) {
  const events = [
    { type: 'message_start', message: { id: 'fixture', model: 'claude-haiku-4-5-20251001', usage } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}
const ordinaryUsage = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('~/lib/.server/ai-usage', async (original) => ({
  ...(await original<typeof import('~/lib/.server/ai-usage')>()),
  checkChatQuota: quotaGate,
  recordChatUsage: ordinaryUsage,
  recordProviderMetric: async () => undefined,
}));
vi.mock('~/lib/.server/llm/project-skills', () => ({ retrieveSkillsForAgentContext: async () => null }));

async function openTurn(id: string, extra = {}, cookie?: string, bearer?: string) {
  return action({
    request: new Request('http://fixture.invalid/api/chat', {
      method: 'POST',
      headers: bearer ? { authorization: `Bearer ${bearer}` } : cookie ? { cookie } : undefined,
      body: JSON.stringify({
        projectId: 'p',
        clientMessageId: id,
        agentPower: { buildTier: 'lite' },
        chatMode: 'build',
        files: {},
        messages: [{ id, role: 'user', content: 'Create a tiny interactive counter' }],
        ...extra,
      }),
    }),
    context: { isolatedAnthropicQualification: q },
    params: {},
  } as Parameters<typeof action>[0]);
}

async function turn(id: string, extra = {}) {
  const response = await openTurn(id, extra);
  const raw = await response.text();

  return { status: response.status, raw, headers: response.headers };
}
beforeAll(async () => {
  if (process.env.VIBECORE_QUALIFICATION_CI_PG16 === '1') {
    const { openQualificationCiPostgres } = await import('./scripts/qa/anthropic-qualification/ci-pg16');
    ({ db, gatewayDb } = await openQualificationCiPostgres());
  } else if (process.env.VIBECORE_QUALIFICATION_LOCAL_PG16 === '1') {
    const { openLocalQualificationPostgres } = await import('./scripts/qa/anthropic-qualification/local-pg16.mjs');
    ({ db, gatewayDb } = await openLocalQualificationPostgres());
  } else {
    db = new PGLITE();
    gatewayDb = db;
  }

  await db.exec(await readFile('scripts/qa/anthropic-qualification/001-enrollment.sql', 'utf8'));
  await db.exec(await readFile('scripts/qa/anthropic-qualification/002-bound-send.sql', 'utf8'));
  await db.exec(await readFile('scripts/qa/anthropic-qualification/003-bound-usage.sql', 'utf8'));
  await db.exec(await readFile('scripts/qa/anthropic-qualification/004-gateway-receipt.sql','utf8'));
  expect((await db.query('SELECT count(*)::int AS n FROM qualification_member')).rows[0].n).toBe(0);
  await db.exec("INSERT INTO qualification_member VALUES ('qa','org','p')");
});
beforeEach(async () => {
  vi.stubGlobal('fetch', () => {
    throw Error('Network prohibited');
  });
  quotaGate.mockReset().mockResolvedValue({ ok: true });
  calls.length = 0;
  api.mockReset();
  api.mockImplementation(async (_request, path) =>
    path === '/projects/p/qualification-audience'
      ? { account: 'qa', organization: 'org', project: 'p', audience: 'qualification' }
      : { user: { id: 'qa' }, connections: [] },
  );
  await db.exec('TRUNCATE qualification_envelope');
  await db.query(
    "INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap,max_calls) VALUES('qa','org','p','r',now()+interval '1 hour','haiku45-standard-usd-v1',$1,17)",
    [17 * amount],
  );
  q = {
    account: 'qa',
    organization: 'org',
    project: 'p',
    run: 'r',
    db,
    dispatch: async (proof) => {
      if (proof.permitHash) {
        const peer = 'vqgw1.' + randomBytes(32).toString('hex');
        const gateway = await buildAiGatewayApp({
          logger: false, agentRunPersistence: null,
          env: { AI_GATEWAY_SHARED_SECRET: randomBytes(32).toString('hex') },
          qualification: { dedicatedPeer:peer, scope:q, db:gatewayDb, confirmationDb:gatewayDb,
            send:wire=>fakeProvider('https://fixture.invalid',{body:wire}) },
        });
        try {
          const response = await gateway.inject({method:'POST',url:'/internal/qualification/messages',
            headers:{authorization:'Bearer '+peer},payload:proof});
          return new Response(response.body,{status:response.statusCode,headers:{'content-type':String(response.headers['content-type'])}});
        } finally {await gateway.close();}
      }
      if (!(await consumeQualificationTicket(gatewayDb,proof))) return new Response(null,{status:403});
      return fakeProvider('https://fixture.invalid',{body:proof.wire});
    },
  };

  fakeProvider = async (_url, init) => {
    calls.push(init!.body as string);
    expect((await db.query('SELECT pending FROM qualification_envelope')).rows[0].pending).toBeTruthy();

    return reply();
  };
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await db?.close();
});
test('checkout stream reaches the normal IDE protocol', async () => {
  const res = await turn('first');
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  expect(calls.length, res.raw).toBeGreaterThan(0);
  expect(res.raw).toContain('First');
});
test('two IDE turns apply file actions, continue a split file and reopen an interactive app', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qualifier-app-'));

  const runtime = {
    workdir: dir,
    writeFile: async (p: string, s: string) => {
      expect(p).toBe('index.html');
      await writeFile(join(dir, p), s);
    },
    readFile: async (p: string) => ({ content: await readFile(join(dir, p), 'utf8') }),
  } as unknown as RuntimeAdapter;

  const start = '<boltArtifact id="app" title="App"><boltAction type="file" filePath="index.html">';
  const end = '</boltAction></boltArtifact>';
  const markup = (label: string) => '<details><summary>Open</summary><p>' + label + '</p></details>';

  const first = start + markup('First'),
    second = start + markup('Edited') + end;

  const fragments = [first, end, second];
  const peer = 'vqgw1.' + randomBytes(32).toString('hex');
  const forwarded: unknown[] = [];

  const gateway = await buildAiGatewayApp({
    logger: false,
    env: { AI_GATEWAY_SHARED_SECRET: randomBytes(32).toString('hex') },
    agentRunPersistence: null,
    qualification: {
      dedicatedPeer: peer,
      scope: { account: 'qa', organization: 'org', project: 'p', run: 'r' },
      db: gatewayDb,
      send: async (wire: string) => {
        calls.push(wire);
        return reply(calls.length === 1 ? 'max_tokens' : 'end_turn', undefined, fragments[calls.length - 1]);
      },
    },
  });

  q.dispatch = async (proof) => {
    forwarded.push(proof);

    if (forwarded.length === 1) {
      for (const patch of [
        { account: 'other' },
        { project: 'other' },
        { organization: 'other' },
        { run: 'other' },
        { wire: 'changed' },
      ]) {
        const rejected = await gateway.inject({
          method: 'POST',
          url: '/internal/qualification/messages',
          headers: { authorization: 'Bearer ' + peer },
          payload: { ...proof, ...patch },
        });
        expect(rejected.statusCode).toBe(403);
      }

      const direct = await gateway.inject({
        method: 'POST',
        url: '/chat/completions',
        headers: { authorization: 'Bearer ' + peer },
        payload: { organizationId: 'org', messages: [] },
      });
      expect(direct.statusCode).toBe(403);

      const legacy = await buildAiGatewayApp({ env: {}, logger: false, agentRunPersistence: null });

      try {
        expect(
          (await legacy.inject({ method: 'POST', url: '/internal/qualification/messages', payload: proof })).statusCode,
        ).toBe(404);
      } finally {
        await legacy.close();
      }

      const missing = await buildAiGatewayApp({
        env: {},
        logger: false,
        agentRunPersistence: null,
        qualification: {
          db,
          send: async () => {
            throw Error('unexpected dispatch');
          },
        },
      });

      try {
        expect(
          (await missing.inject({ method: 'POST', url: '/internal/qualification/messages', payload: proof }))
            .statusCode,
        ).toBe(403);
      } finally {
        await missing.close();
      }
      expect(calls).toHaveLength(0);
    }

    const res = await gateway.inject({
      method: 'POST',
      url: '/internal/qualification/messages',
      headers: { authorization: 'Bearer ' + peer },
      payload: proof,
    });

    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'content-type': String(res.headers['content-type']) },
    });
  };

  try {
    for (const [turnId, label] of [
      ['build', 'First'],
      ['edit', 'Edited'],
    ]) {
      const history =
        turnId === 'build'
          ? {}
          : {
              files: { 'index.html': { type: 'file', content: await readFile(join(dir, 'index.html'), 'utf8') } },
              messages: [{ role: 'user', id: turnId, content: 'Edit the existing disclosure to say Edited' }],
            };

      const res = await turn(turnId, history);
      expect(res.headers.get('content-type')).toContain('text/event-stream');

      const actions: ActionCallbackData[] = [];
      const parser = new StreamingMessageParser({ callbacks: { onActionClose: (a) => actions.push(a) } });

      let text = '';

      for (const line of res.raw.split('\n')) {
        if (line.startsWith('0:')) {
          text += JSON.parse(line.slice(2));
          parser.parse(turnId, text);
        }
      }
      expect(actions, res.raw.slice(-1500)).toHaveLength(1);

      const runner = new ActionRunner(runtime, () => {
        throw Error('shell disabled in fixture');
      });

      try {
        expect(actions[0].action.type).toBe('file');
        runner.addAction(actions[0]);
        await runner.runAction(actions[0], false);
        expect(runner.consumeConfirmedFileWrite(actions[0].actionId)?.filePath).toBe('index.html');
      } finally {
        runner.abortAll();
      }

      const ui = new JSDOM(await readFile(join(dir, 'index.html'), 'utf8'));

      try {
        const panel = ui.window.document.querySelector('details')!;
        expect(panel.open).toBe(false);
        panel.querySelector('summary')!.click();
        expect(panel.open).toBe(true);
        expect(panel.querySelector('p')?.textContent).toBe(label);
      } finally {
        ui.window.close();
      }
    }
    expect(forwarded).toHaveLength(3);

    const replay = await gateway.inject({
      method: 'POST',
      url: '/internal/qualification/messages',
      headers: { authorization: 'Bearer ' + peer },
      payload: forwarded[0] as object,
    });
    expect(replay.statusCode).toBe(403);
    expect(calls.length).toBe(3);
    expect(calls[1]).toContain('First');
    expect(calls[2]).toContain('Edited');
    expect(
      (await db.query('SELECT committed::integer AS committed FROM qualification_envelope')).rows[0].committed,
    ).toEqual(amount * 3);
  } finally {
    await gateway.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('concurrent admission, unknown result and replay retain the original commitment', async () => {
  let enter!: () => void, release!: () => void;

  const ready = new Promise<void>((r) => (enter = r));

  let sends = 0;

  fakeProvider = async () => {
    sends++;
    enter();
    await new Promise<void>((r) => (release = r));
    throw Error('fixture timeout');
  };

  const a = turn('concurrent');
  await ready;
  await turn('other');
  release();
  await a;
  await turn('again');
  expect(sends).toBe(1);
  expect((await db.query('SELECT pending FROM qualification_envelope')).rows[0].pending).toBe('concurrent:0');
});
test('unknown usage and exhausted shared balance block further physical sends', async () => {
  await db.query('UPDATE qualification_envelope SET cap=$1', [amount]);

  const original = fakeProvider;

  fakeProvider = async (...args) => {
    await original(...args);
    return reply('end_turn', { input_tokens: 1, output_tokens: 1, server_tool_calls: 1 });
  };
  await turn('unknown');
  await turn('blocked');
  expect(calls).toHaveLength(1);
  expect((await db.query('SELECT pending FROM qualification_envelope')).rows[0].pending).toBe('unknown:0');
});
test('verified scope, tier, admission and tariff precede transport', async () => {
  expect((await turn('power', { agentPower: { buildTier: 'power' } })).status).toBe(409);
  expect((await turn('mcp', { enabledMcpServers: ['external'] })).status).toBe(409);
  api.mockResolvedValueOnce({ user: { id: 'other' } });
  expect((await turn('who')).status).toBe(403);
  await db.exec("UPDATE qualification_envelope SET tariff='unpriced'");
  await turn('price');
  q.db = {
    query: async () => {
      throw Error('unavailable');
    },
  };
  await turn('offline');
  expect(calls).toHaveLength(0);
});
test('the next SDK request cannot leave after a completed turn consumes the budget', async () => {
  await db.query('UPDATE qualification_envelope SET cap=$1', [amount]);
  await turn('paid-once');
  await turn('no-funds');
  expect(calls).toHaveLength(1);
  expect(calls.join('')).not.toMatch(/"cache_control":|"tools":|"tool_choice":/);
  expect(JSON.parse(calls[0]).max_tokens).toBe(8192);
});
test('an explicit different model and an image fail before transport', async () => {
  for (const [id, message] of [
    ['model', { role: 'user', content: '[Model: claude-sonnet-4-6]\n\nCreate an app' }],
    ['image', { role: 'user', content: 'look', parts: [{ type: 'image' }] }],
  ] as const) {
    expect((await turn(id, { messages: [message] })).status).toBe(409);
  }
  expect(calls).toHaveLength(0);
});
test('IDE receives a text frame while vendor stream is open and reservation still pending', async () => {
  let finish!: () => void;
  let closed = false;

  fakeProvider = async () => {
    const raw = await reply('end_turn', undefined, 'Building the project now. ' + artifact).text(),
      cut = raw.indexOf('event: content_block_stop'),
      enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(enc.encode(raw.slice(0, cut)));

          finish = () => {
            if (closed) {
              return;
            }

            closed = true;
            ctrl.enqueue(enc.encode(raw.slice(cut)));
            ctrl.close();
          };
          setTimeout(finish, 4000).unref();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };

  const res = await openTurn('live');
  const reader = res.body!.getReader();

  let raw = '';

  try {
    while (!raw.includes('0:"Building')) {
      const { value, done } = await reader.read();
      expect(done).toBe(false);
      raw += new TextDecoder().decode(value);
    }
    expect(closed).toBe(false);
    expect((await db.query('SELECT pending FROM qualification_envelope')).rows[0].pending).toBe('live:0');
  } finally {
    finish?.();
  }

  while (!(await reader.read()).done) {
    /* consume the same response to its terminal frame */
  }
  expect((await db.query('SELECT pending FROM qualification_envelope')).rows[0].pending).toBeNull();
});
test('budget shared across eight continuations and a second turn rejects physical send eighteen', async () => {
  await db.query('UPDATE qualification_envelope SET cap=$1', [18 * amount]);

  const original = fakeProvider;

  fakeProvider = async (...args) => {
    await original(...args);
    return reply(calls.length === 9 ? 'end_turn' : 'max_tokens', undefined, artifact);
  };
  await turn('long-one');
  await turn('long-two');
  expect(calls).toHaveLength(17);
  expect(
    (await db.query('SELECT committed::integer AS committed FROM qualification_envelope')).rows[0].committed,
  ).toEqual(amount * 17);
});

test.each([
  { account: 'different', organization: 'org', project: 'p', audience: 'qualification' },
  { account: 'qa', organization: 'other', project: 'p', audience: 'qualification' },
  { account: 'qa', organization: 'org', project: 'other', audience: 'qualification' },
  { account: 'qa', organization: 'org', project: 'p', audience: 'ordinary' },
])('requires the API audience even if the browser declares qualification', async (receipt) => {
  api.mockResolvedValueOnce(receipt);
  expect((await turn('scope', { audience: 'qualification' })).status).toBe(403);
  expect(calls).toHaveLength(0);
});
test('the database refuses a mismatched organization before a ticket is issued', async () => {
  await expect(db.exec("UPDATE qualification_envelope SET organization='other'")).rejects.toMatchObject({
    code: '23503',
  });
  expect(calls).toHaveLength(0);
});
test('enrollment survives permit removal and an unavailable or old qualified replica never falls back', async () => {
  const scope = { account: 'qa', organization: 'org', project: 'p', audience: 'qualification' };
  const ordinary = vi.fn(async () => new Response(null, { status: 204 }));

  const decide = (s: typeof scope, qualified: () => Promise<Response>) =>
    routeQualificationSpend(s, db, ordinary, qualified);
  await db.exec('DELETE FROM qualification_envelope');

  for (const status of [403, 404, 503]) {
    expect((await decide(scope, async () => new Response(null, { status }))).status).toBe(status);
  }
  expect(
    (
      await decide(scope, async () => {
        throw Error('replica unavailable');
      })
    ).status,
  ).toBe(503);

  const permit = vi.fn(async () => new Response(null, { status: 200 }));

  for (const key of ['account', 'organization', 'project']) {
    expect((await decide({ ...scope, [key]: 'other' }, permit)).status).toBe(403);
  }
  expect(
    (
      await routeQualificationSpend(
        scope,
        {
          query: async () => {
            throw Error();
          },
        },
        ordinary,
        permit,
      )
    ).status,
  ).toBe(503);
  expect(permit).not.toHaveBeenCalled();
  expect(ordinary).not.toHaveBeenCalled();
  expect(
    (await decide({ account: 'a2', organization: 'o2', project: 'p2', audience: 'ordinary' }, permit)).status,
  ).toBe(204);
  expect(ordinary).toHaveBeenCalledTimes(1);
});
test('a restored empty registry cannot downgrade a dedicated authenticated session', async () => {
  const ordinary = vi.fn(async () => new Response(null, { status: 204 }));
  const qualified = vi.fn(async () => new Response(null, { status: 200 }));
  const registry = { query: async () => ({ rows: [] }) };

  for (const audience of ['qualification', undefined]) {
    const scope = { account: 'qa', organization: 'org', project: 'p', audience };
    expect((await routeQualificationSpend(scope, registry, ordinary, qualified)).status).toBe(403);
  }
  expect(ordinary).not.toHaveBeenCalled();
  expect(qualified).not.toHaveBeenCalled();
});
test.each(['max_tokens', 'lost-response'])(
  'one authorized send holds across %s, subagent, replay and a fresh turn',
  async (outcome) => {
    // Deliberately leave ample money for a second call. The call limit is independent.
    await db.exec('UPDATE qualification_envelope SET max_calls=1');

    const peer = 'vqgw1.' + randomBytes(32).toString('hex');

    let sends = 0;

    const gateway = await buildAiGatewayApp({
      logger: false,
      env: { AI_GATEWAY_SHARED_SECRET: randomBytes(32).toString('hex') },
      agentRunPersistence: null,
      qualification: {
        dedicatedPeer: peer,
        scope: { account: 'qa', organization: 'org', project: 'p', run: 'r' },
        db: gatewayDb,
        send: async () => {
          sends++;

          if (outcome === 'lost-response') {
            throw Error();
          }

          return reply('max_tokens');
        },
      },
    });

    const headers = { authorization: 'Bearer ' + peer };

    let first: Parameters<typeof q.dispatch>[0] | undefined;

    q.dispatch = async (proof) => {
      first ??= proof;

      const res = await gateway.inject({
        method: 'POST',
        url: '/internal/qualification/messages',
        headers,
        payload: proof,
      });

      return new Response(res.body, {
        status: res.statusCode,
        headers: { 'content-type': String(res.headers['content-type']) },
      });
    };

    try {
      await turn('single');
      expect(sends).toBe(1);
      expect(first).toBeDefined();
      expect(
        (await gateway.inject({ method: 'POST', url: '/internal/qualification/messages', headers, payload: first! }))
          .statusCode,
      ).toBe(403);

      for (const url of ['/v1/agent-runs', '/v1/agent-runs/stream']) {
        expect(
          (await gateway.inject({ method: 'POST', url, headers, payload: { organizationId: 'org', projectId: 'p' } }))
            .statusCode,
        ).toBe(403);
      }
      await turn('single');
      await turn('next');
      expect(sends).toBe(1);

      const {
        rows: [ledger],
      } = await db.query(
        'SELECT cardinality(calls) AS n, committed::integer AS cost,pending FROM qualification_envelope',
      );
      expect(ledger).toEqual({ n: 1, cost: amount, pending: outcome === 'lost-response' ? 'single:0' : null });
    } finally {
      await gateway.close();
    }
  },
);

test.each(['legacy', 'settled', 'lost', 'canceled','wallet-settled','wallet-lost','wallet-canceled','wallet-empty','wallet-down'])('server-issued session, %s, reaches the authenticated quota authority', async (outcome) => {
  const bound = outcome !== 'legacy';
  const { buildApiApp } = await import('./services/api/src/app');
  const { TestApiStore } = await import('./services/api/src/tests/test-api-store');
  const { apiRequest, sessionCookie } =
    await vi.importActual<typeof import('~/lib/enterprise-api.server')>('~/lib/enterprise-api.server');
  const store = new TestApiStore();
  const options = { store, emailProvider: { send: async () => {} } };
  const seed = await buildApiApp(options);
  let issuer;
  try {
    const reg = await seed.inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: 'auth@qualification.invalid',
        password: 'synthetic-password',
        name: 'Fixture',
        organizationName: 'Fixture',
      },
    });
    expect(reg.statusCode).toBe(201);
    const { token, organization } = reg.json();
    const headers = { authorization: 'Bearer ' + token };
    const created = await seed.inject({
      method: 'POST',
      url: '/orgs/' + organization.id + '/projects',
      headers,
      payload: { name: 'fixture' },
    });
    expect(created.statusCode).toBe(201);
    const project = created.json().project.id;
    const account = (await seed.inject({ method: 'GET', url: '/auth/me', headers })).json().user.id;
    const scope = { account, organization: organization.id, project };
    const { generateKeyPair } = await import('jose');
    const pair = await generateKeyPair('EdDSA');
    issuer = await buildApiApp({
      ...options,
      qualificationSessionSigningKey: pair.privateKey,
      qualificationGatewayExclusion: scope,
      qualificationAudienceRegistry: gatewayDb,
    });
    const audienceApi = issuer;
    await db.query('INSERT INTO qualification_member(account,organization,project) VALUES($1,$2,$3)', [
      account,
      organization.id,
      project,
    ]);
    await db.query(
      "INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap,max_calls) VALUES($1,$2,$3,'session-proof',now()+interval '1 hour','haiku45-standard-usd-v1',$4,1)",
      [account, organization.id, project, 2 * amount],
    );
    Object.assign(q, scope, { run: 'session-proof' });
    api.mockImplementation(apiRequest);
    // Only the local HTTP transport is replaced. Cookie selection, bearer auth,
    // session lookup, project authorization and SQL membership run normally.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(new URL(url).pathname).toBe('/projects/' + project + '/qualification-audience');
      const result = await audienceApi.inject({
        method: 'GET',
        url: new URL(url).pathname,
        headers: Object.fromEntries(new Headers(init.headers)),
      });
      return new Response(result.body, { status: result.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const before = await openTurn('unclassified', { projectId: project, audience: 'qualification' });
    expect(before.status).toBe(503);
    expect(calls).toHaveLength(0);
    const cookie = sessionCookie(token).split(';')[0];
    fakeProvider = async () => {
      calls.push('fixture-dispatch');
      return reply('max_tokens');
    };
    const signed = await audienceApi.inject({
      method: 'POST',
      url: '/projects/' + project + '/qualification-session',
      headers,
    });
    expect(signed.statusCode).toBe(200);
    const dedicated = signed.json().session;
    const ordinaryChat = await action({
      request: new Request('http://fixture.invalid/api/chat', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + dedicated },
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(ordinaryChat.status).toBe(403);
    expect(calls).toHaveLength(0);
    const ordinary = await seed.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: 'Bearer ' + dedicated },
    });
    expect(ordinary.statusCode).toBe(401);
    if (process.env.QUALIFICATION_LEGACY_CHECKOUT) {
      const { spawnSync } = await import('node:child_process');
      // Send the ephemeral credential on stdin. Only the HTTP status exits the child.
      const legacy = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
        import { readFileSync } from 'node:fs';
        import { buildApiApp } from './services/api/src/app.ts';
        import { TestApiStore } from './services/api/src/tests/test-api-store.ts';
        const app = await buildApiApp({ store: new TestApiStore() });
        try {
          const reply = await app.inject({ method: 'GET', url: '/auth/me',
            headers: { authorization: 'Bearer ' + readFileSync(0, 'utf8') } });
          process.exitCode = reply.statusCode === 401 ? 0 : 1;
        } finally { await app.close(); }
      `,
        ],
        {
          cwd: process.env.QUALIFICATION_LEGACY_CHECKOUT,
          input: dedicated,
          encoding: 'utf8',
          timeout: 30000,
          env: { NODE_ENV: 'test', PATH: process.env.PATH },
        },
      );
      expect(legacy.status, legacy.stderr.slice(-1500)).toBe(0);
    }
    Object.assign(q, { dedicatedSession: { verificationKey: pair.publicKey } });
    expect((await openTurn('wrong', { projectId: project }, cookie)).status).toBe(503);
    expect(calls).toHaveLength(0);
    // The live issuer role only exposes its two qualification routes. Exercise
    // the real quota reader before the separately mocked SDK transport test.
    const paid = outcome.startsWith('wallet-');
    const ledger = paid ? new PGLITE() : undefined;
    if (ledger) {
      await store.ensureCreditWallet(organization.id);
      await ledger.exec('CREATE TABLE "Plan"(id text PRIMARY KEY); CREATE TABLE "Organization"(id text PRIMARY KEY)');
      for (const m of ['0036_credits_wallet_and_model_registry','0037_credit_packs_and_power_tiers','0086_credit_reservations'])
        await ledger.exec(await readFile('packages/database/prisma/migrations/'+m+'/migration.sql','utf8'));
      await ledger.query('INSERT INTO "Organization" VALUES ($1)',[organization.id]);
      await ledger.query(`INSERT INTO "CreditWallet"(id,"organizationId","balanceCents","updatedAt") VALUES ('w',$1,$2,now())`,[organization.id,outcome==='wallet-empty'?0:100]);
      await ledger.query(`INSERT INTO "CreditPack"(id,"organizationId","purchasedCents","remainingCents","expiresAt") VALUES
        ('old',$1,2,2,now()+interval '1 day'),('new',$1,3,3,now()+interval '2 days')`,[organization.id]);
    }
    const {captiveQualificationWallet} = await import('./services/api/src/qualification-wallet');
    const wallet = ledger ? captiveQualificationWallet(work => ledger.transaction((tx:typeof ledger) => work({query:async(sql,args)=>(await tx.query(sql,args)).rows})),
      {query:async(sql,args)=>(await gatewayDb.query(sql,args)).rows},0.3) : undefined;
    const privateIssuer = await buildApiApp({
      ...options,
      qualificationIssuerOnly: true,
      qualificationBoundSend: bound,
      captiveWallet:wallet,
      qualificationSessionLimit: { run: q.run, expires: Date.now() + 60_000 },
      qualificationSessionSigningKey: pair.privateKey,
      qualificationGatewayExclusion: scope,
      qualificationAudienceRegistry: gatewayDb,
    });
    try {
      const quotaPath = '/projects/' + project + '/ai/check-quota';
      const businessQuota = await seed.inject({ method: 'POST', url: quotaPath, headers, payload: {} });
      expect(businessQuota.statusCode).toBe(200);
      expect(businessQuota.json().ok).toBe(true);
      const unavailable = await privateIssuer.inject({ method: 'POST', url: quotaPath, headers, payload: {} });
      expect(unavailable.statusCode).toBe(404);
      if (bound) {
        const issue = () => privateIssuer.inject({ method: 'POST', url: '/projects/' + project + '/qualification-session', headers });
        vi.stubEnv('BILLING_CREDITS_ENABLED', 'true');
        if (!paid) expect((await issue()).statusCode).toBe(402);
        vi.stubEnv('BILLING_CREDITS_ENABLED', undefined);
        expect((await issue()).statusCode).toBe(503);
        vi.stubEnv('BILLING_CREDITS_ENABLED', paid?'true':'false');
        await store.createQuotaOverride({ organizationId: organization.id, key: 'ai.messages', limit: 0, reason: 'synthetic denial' });
        expect((await issue()).statusCode).toBe(402);
        for (const key of ['ai.messages', 'ai.inputTokens', 'ai.outputTokens'] as const) {
          await store.createQuotaOverride({ organizationId: organization.id, key, limit: 300000, reason: 'synthetic quota' });
        }
        if (paid) vi.stubEnv('BILLING_CREDITS_ENABLED','true');
        if (outcome==='wallet-empty' || outcome==='wallet-down') {
          if (outcome==='wallet-down') await ledger.exec('DROP TABLE "CreditReservation"');
          const rejected = await issue();
          expect(rejected.statusCode).toBe(outcome==='wallet-empty'?402:503);
          expect(rejected.json().session).toBeUndefined();
          expect(calls).toHaveLength(0);
          return;
        }
        const responses = await Promise.all([issue(), issue()]);
        expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
        const permit = responses.find(r => r.statusCode === 200)!.json().session;
        Object.assign(q, { captiveWallet:wallet,dedicatedSession: { verificationKey: pair.publicKey, boundSend: true } });
        const { decodeJwt, SignJWT } = await import('jose');
        const claims = decodeJwt(permit.slice('vcq1.'.length));
        const otherSession = await new SignJWT({ ...claims, sid: '0'.repeat(64) })
          .setProtectedHeader({ alg: 'EdDSA', typ: 'vc-qualification+jwt' }).sign(pair.privateKey);
        await (await openTurn('another-session', {projectId: project}, undefined, 'vcq1.' + otherSession)).text();
        await (await openTurn('old', { projectId: project }, undefined, dedicated)).text();
        await (await openTurn('power', { projectId: project, agentPower: { buildTier: 'power' } }, undefined, permit)).text();
        await (await openTurn('tools', { projectId: project, tools: ['other'] }, undefined, permit)).text();
        await (await openTurn('wrong-project', { projectId: 'p' }, undefined, permit)).text();
        expect(calls).toHaveLength(0);
        const { fenceUnsentQualification } = await import('./services/api/src/qualification-unsent');
        const { createHash } = await import('node:crypto');
        const boundIdentity = { ...scope, run: q.run, hash: createHash('sha256').update(permit.slice(5)).digest('hex') };
        expect(await fenceUnsentQualification(gatewayDb, { ...boundIdentity, project: 'unknown' })).toBe(false);
        if (paid) {
          vi.stubEnv('BILLING_CREDITS_ENABLED', undefined);
          expect((await openTurn('unknown-mode', {projectId:project},undefined,permit)).status).toBe(503);
          vi.stubEnv('BILLING_CREDITS_ENABLED','true');
        }
        if (outcome === 'canceled' || outcome==='wallet-canceled') {
          expect(await fenceUnsentQualification(gatewayDb, boundIdentity)).toBe(true);
          expect(await fenceUnsentQualification(gatewayDb, boundIdentity)).toBe(true);
          if (wallet) {
            await wallet.unsent({actor:account,organization:organization.id,project,sessionHash:String(claims.sid),route:'/internal/qualification/chat',run:q.run,permitHash:boundIdentity.hash});
            expect((await ledger.query('SELECT "heldCents" FROM "CreditWallet"')).rows).toEqual([{heldCents:0}]);
          }
          await (await openTurn('after-cancel', { projectId: project }, undefined, permit)).text();
          expect(calls).toHaveLength(0);
          return;
        }
        if (paid) ordinaryUsage.mockClear();
        if (outcome==='wallet-settled') fakeProvider = async () => {
          const beforeSend = await ledger.query('SELECT status,"amountCents" FROM "CreditReservation"');
          expect(beforeSend.rows).toEqual([{status:'QUALIFICATION_IN_FLIGHT',amountCents:33}]);
          calls.push('accepted');
          return reply('end_turn',{input_tokens:50000,output_tokens:1});
        };
        const lost=outcome==='lost'||outcome==='wallet-lost';
        if (lost) {
          fakeProvider = async () => { calls.push('accepted'); throw Error('synthetic lost response'); };
        }
        const outputs = await Promise.all(['attempt','again'].map(async id => (await openTurn(id, {projectId: project}, undefined, permit)).text()));
        if (outcome==='wallet-settled') expect(outputs.filter(output=>output.includes('First'))).toHaveLength(1);
        await (await openTurn('after', {projectId: project}, undefined, permit)).text();
        expect(calls).toHaveLength(1);
        expect(await fenceUnsentQualification(gatewayDb, boundIdentity)).toBe(false);
        const receipt = (await db.query('SELECT usage_input, usage_output, measured_microusd, committed::int AS maximum, pending, cardinality(calls) AS sends FROM qualification_envelope WHERE account=$1', [account])).rows;
        if (paid) {
          expect(ordinaryUsage).not.toHaveBeenCalled();
          expect((await ledger.query('SELECT "balanceCents","heldCents" FROM "CreditWallet"')).rows).toEqual([{balanceCents:lost?100:97,heldCents:lost?33:0}]);
          expect((await ledger.query('SELECT "inputTokens","outputTokens","creditCents" FROM "AgentCheckpoint"')).rows).toEqual(lost?[]:[{inputTokens:50000,outputTokens:1,creditCents:8}]);
          expect((await ledger.query('SELECT "remainingCents" FROM "CreditPack" ORDER BY id')).rows).toEqual([{remainingCents:lost?3:0},{remainingCents:lost?2:0}]);
        }
        expect(receipt).toEqual([{ usage_input: lost ? null : paid?50000:5, usage_output: lost ? null : 1, measured_microusd: lost ? null : paid?50005:10, maximum: amount,
          pending: lost ? expect.stringMatching(/^(attempt|again):0$/) : null, sends: 1 }]);
        return;
      }
      const issued = await privateIssuer.inject({
        method: 'POST',
        url: '/projects/' + project + '/qualification-session',
        headers,
      });
      expect(issued.statusCode).toBe(200);
      const signedSession = issued.json().session;
      const { checkChatQuota } =
        await vi.importActual<typeof import('~/lib/.server/ai-usage')>('~/lib/.server/ai-usage');
      quotaGate.mockImplementation(checkChatQuota);
      await Promise.all(
        ['with-real-quota', 'with-real-quota', 'other-turn'].map(async (id) => {
          const response = await openTurn(id, { projectId: project }, undefined, signedSession);
          expect(await response.text()).toContain('QUALIFICATION_UNAVAILABLE');
        }),
      );
      expect(calls).toHaveLength(0);
      const { rows } = await db.query(
        'SELECT committed::int AS amount, cardinality(calls) AS calls, pending FROM qualification_envelope WHERE account=$1',
        [account],
      );
      expect(rows).toEqual([{ amount: 0, calls: 0, pending: null }]);
    } finally {
      vi.unstubAllEnvs();
      await privateIssuer.close();
      await ledger?.close();
      quotaGate.mockResolvedValue({ ok: true });
    }
    await (await openTurn('attempt', { projectId: project }, undefined, dedicated)).text();
    await (await openTurn('again', { projectId: project }, undefined, dedicated)).text();
    expect(calls).toHaveLength(1);
  } finally {
    await issuer?.close();
    await seed.close();
  }
});

test('one-call envelope serializes two competing admissions and retains a lost response', async () => {
  await db.exec('UPDATE qualification_envelope SET max_calls=1');
  let arrivals = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  const used = new Set<string>();
  q.db = {
    query: async (sql, args) => {
      if (!sql.includes('SET pending=$4')) return db.query(sql, args);
      const contender = String(args[4]);
      if (!used.has(contender) && (contender === 'left' || contender === 'right')) {
        used.add(contender);
        if (++arrivals === 2) release();
        await both;
      }
      return (contender === 'right' ? gatewayDb : db).query(sql, args);
    },
  };
  let first: Parameters<typeof q.dispatch>[0] | undefined;
  let sends = 0;
  q.dispatch = async (proof) => {
    expect(await consumeQualificationTicket(gatewayDb, proof)).toBe(true);
    first = proof;
    sends++;
    throw Error('synthetic response lost');
  };
  await Promise.all([turn('left'), turn('right')]);
  expect(arrivals).toBe(2);
  expect(sends).toBe(1);
  expect(first).toBeDefined();
  expect(await consumeQualificationTicket(db, first!)).toBe(false);
  await turn('again');
  expect(sends).toBe(1);
  const {
    rows: [receipt],
  } = await gatewayDb.query(
    'SELECT committed::int AS amount, pending, cardinality(calls) AS calls, ticket_digest IS NULL AS consumed FROM qualification_envelope',
    [],
  );
  expect(receipt).toEqual({ amount, pending: first!.slot, calls: 1, consumed: true });
});

test('a provider response with a different media subtype keeps the original commitment pending', async () => {
  fakeProvider = async () => {
    calls.push('captive response');

    const response = reply();
    response.headers.set('content-type', 'text/event-stream-summary');

    return response;
  };
  await turn('media-type');

  const { rows } = await db.query('SELECT committed, pending FROM qualification_envelope');
  expect(rows[0].pending).toBe('media-type:0');
  expect(Number(rows[0].committed)).toBe(amount);
  await turn('next');
  expect(calls).toHaveLength(1);
});

test('regressing cumulative usage freezes the envelope before a second physical send', async () => {
  fakeProvider = async () => {
    calls.push('fixture');
    return reply('end_turn', { input_tokens: 5, output_tokens: 2 });
  };
  await turn('regressing');
  await turn('second');
  expect(calls).toHaveLength(1);

  const { rows } = await db.query('SELECT committed, pending FROM qualification_envelope');
  expect(rows[0].pending).toBe('regressing:0');
  expect(Number(rows[0].committed)).toBe(amount);
});

test.each([402, 403, 503, 200])('quota preflight %i without approval sends nothing', async (status) => {
  const { checkChatQuota } = await vi.importActual<typeof import('~/lib/.server/ai-usage')>('~/lib/.server/ai-usage');
  quotaGate.mockImplementation(checkChatQuota);

  const quotaFetch = vi.fn(async (url: string) => {
    expect(new URL(url).pathname).toMatch(/\/projects\/p\/ai\/check-quota$/);
    return new Response('{}', { status });
  });
  vi.stubGlobal('fetch', quotaFetch);
  await (await openTurn('quota', {}, 'vc_session=synthetic')).text();
  expect(quotaFetch).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(0);

  const { rows } = await db.query('SELECT committed, pending FROM qualification_envelope');
  expect(Number(rows[0].committed)).toBe(0);
  expect(rows[0].pending).toBeNull();
});

test('one-call tariff admits one physical send after an affirmative project quota response', async () => {
  await db.query('UPDATE qualification_envelope SET cap=$1, max_calls=1', [amount]);

  const { checkChatQuota } = await vi.importActual<typeof import('~/lib/.server/ai-usage')>('~/lib/.server/ai-usage');
  quotaGate.mockImplementation(checkChatQuota);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      expect(new URL(url).pathname).toMatch(/\/projects\/p\/ai\/check-quota$/);
      return Response.json({ ok: true });
    }),
  );

  for (const turnId of ['first', 'first', 'other']) {
    await (await openTurn(turnId, {}, 'vc_session=synthetic')).text();
  }
  expect(calls).toHaveLength(1);

  const { rows } = await db.query('SELECT committed, pending FROM qualification_envelope');
  expect(Number(rows[0].committed)).toBe(amount);
  expect(rows[0].pending).toBeNull();
});

test('bound gateway refuses absent confirmation identity before consuming or dispatching', async () => {
  const peer = 'vqgw1.' + randomBytes(32).toString('hex');
  const query = vi.fn(gatewayDb.query.bind(gatewayDb));
  const send = vi.fn(async () => reply());
  const gateway = await buildAiGatewayApp({
    logger: false, agentRunPersistence: null,
    env: { AI_GATEWAY_SHARED_SECRET: randomBytes(32).toString('hex') },
    qualification: { dedicatedPeer: peer, scope: q, db: {query}, send },
  });
  try {
    const response = await gateway.inject({
      method: 'POST', url: '/internal/qualification/messages', headers: {authorization: 'Bearer '+peer},
      payload: {account:q.account,organization:q.organization,project:q.project,run:q.run,slot:'s',
        wire:'{}',ticket:'1'.repeat(64),permitHash:'2'.repeat(64)},
    });
    expect(response.statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    await gateway.close();
  }
});
