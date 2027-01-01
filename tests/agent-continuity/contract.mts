import assert from 'node:assert/strict';
import test from 'node:test';
import { creerSuiviDeChaine } from '../../app/lib/.server/llm/chaine-de-generation.ts';

// Only the chain tracker is production code. This fixture owns one fictional project and one fixed prompt.
function garden() {
  const runs = new Map<string, ReturnType<typeof createRun>>();
  let starts = 0;

  function createRun() {
    const id = 'garden-' + ++starts;
    const stop = new AbortController();
    const chain = creerSuiviDeChaine(1000, stop.signal);
    const events = ['<h1>'];
    let state: 'running' | 'generated' | 'stopped' | 'expired' = 'running';
    chain.debut();
    const finished = chain.attendre();

    chain.signal.addEventListener('abort', () => {
      state = chain.delaiDepasse() ? 'expired' : 'stopped';
      chain.fin();
    }, { once: true });

    return {
      id,
      finished,
      subscribe(connection: AbortSignal, cursor = 0) {
        return () => {
          if (connection.aborted) return undefined;

          const delta = events.slice(cursor);
          cursor = events.length;
          return { id, state, delta, cursor };
        };
      },
      // Deterministic second step. No tools or file writes.
      advance() {
        if (state !== 'running') return;
        events.push('Jardin</h1>');
        state = 'generated';
        chain.fin();
      },
      cancel() {
        if (state === 'running') stop.abort();
      },
    };
  }

  return {
    starts: () => starts,
    submit(turn: string) {
      const existing = runs.get(turn);
      if (existing) return existing;

      const run = createRun();
      runs.set(turn, run);
      return run;
    },
  };
}

test('current chain wiring aborts when the request is lost', async () => {
  const request = new AbortController();
  const chain = creerSuiviDeChaine(1000, request.signal);
  chain.debut();
  const finished = chain.attendre();
  request.abort();
  assert.equal(chain.signal.aborted, true);
  chain.fin();
  assert.equal(await finished, false);
});

test('contract: a disconnected reader catches up after generation without replaying the prefix', async () => {
  const project = garden();
  const run = project.submit('home');
  const tab = new AbortController();
  const read = run.subscribe(tab.signal);
  const first = read();
  assert.ok(first);
  assert.deepEqual(first.delta, ['<h1>']);
  tab.abort();
  run.advance();
  assert.equal(await run.finished, false);
  assert.equal(read(), undefined);
  const resume = project.submit('home').subscribe(new AbortController().signal, first.cursor);
  assert.deepEqual(resume(), { id: first.id, state: 'generated', delta: ['Jardin</h1>'], cursor: 2 });
  assert.deepEqual(resume()?.delta, []);
  assert.equal(project.starts(), 1);
});

test('contract: explicit stop is terminal even after disconnect and a late result', async () => {
  const project = garden();
  const run = project.submit('home');
  const tab = new AbortController();
  const read = run.subscribe(tab.signal);
  tab.abort();
  assert.equal(read(), undefined);
  run.cancel();
  run.cancel();
  run.advance();
  assert.equal(await run.finished, false);
  const resume = project.submit('home').subscribe(new AbortController().signal);
  assert.deepEqual(resume(), { id: run.id, state: 'stopped', delta: ['<h1>'], cursor: 1 });
  assert.equal(project.starts(), 1);
});

test('contract: retries share one producer per turn and terminal results are stable', async () => {
  const project = garden();
  const run = project.submit('home');
  const retry = project.submit('home');
  assert.equal(run, retry);
  assert.equal(project.starts(), 1);
  retry.advance();
  run.advance();
  run.cancel();
  await run.finished;
  assert.equal(project.submit('home'), run);
  assert.equal(project.starts(), 1);
  assert.equal(run.subscribe(new AbortController().signal)()?.state, 'generated');
  const next = project.submit('about');
  assert.notEqual(next.id, run.id);
  next.advance();
  await next.finished;
});
