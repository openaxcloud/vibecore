import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { issueFixture, dispatch } from './ceiling.mjs';

const dbDir = (t) => {
  const d = mkdtempSync(join(tmpdir(), 'qualification-'));
  t.onTestFinished(() => rmSync(d, { recursive: true, force: true }));
  return join(d, 'gate.db');
};
const permit = {
  account: 'qa',
  project: 'demo',
  run: 'one',
  model: 'synthetic-fixed',
  context: 100,
  output: 10,
  inputRate: 2000000,
  outputRate: 3000000,
  limit: 230,
  expires: Date.now() + 60000,
};
const call = { account: 'qa', project: 'demo', run: 'one', turn: 1, segment: 0 };
const body = { model: permit.model, max_tokens: 10, messages: [{ role: 'user', content: 'bonjour' }] };
const ok = () => ({ input_tokens: 12, output_tokens: 3 });
test('reserve before dispatch across two connections; duplicate and over-budget stay closed', async (t) => {
  const file = dbDir(t),
    a = new DatabaseSync(file),
    b = new DatabaseSync(file);
  t.onTestFinished(() => {
    a.close();
    b.close();
  });
  issueFixture(a, permit);
  let release,
    calls = 0;
  const pending = dispatch(a, call, body, () => {
    calls++;
    return new Promise((r) => {
      release = r;
    });
  });
  await assert.rejects(
    dispatch(b, { ...call, turn: 2 }, body, () => {
      calls++;
    }),
  );
  await assert.rejects(
    dispatch(b, call, body, () => {
      calls++;
    }),
  );
  release(ok());
  await pending;
  await assert.rejects(
    dispatch(b, call, body, () => {
      calls++;
    }),
  );
  assert.equal(calls, 1);
  assert.equal(a.prepare('select spent from permit').get().spent, 230);
});
test('timeout or absent usage holds full amount across reopen and stops future sends', async (t) => {
  for (const send of [
    () => {
      throw Error('timeout');
    },
    () => ({}),
    () => ({ ...ok(), cache_creation_input_tokens: 1 }),
  ]) {
    const file = dbDir(t),
      a = new DatabaseSync(file);
    issueFixture(a, { ...permit, limit: 460 });
    await assert.rejects(dispatch(a, call, body, send));
    a.close();
    const b = new DatabaseSync(file);
    let calls = 0;
    await assert.rejects(
      dispatch(b, { ...call, segment: 1 }, body, () => {
        calls++;
      }),
    );
    assert.equal(calls, 0);
    assert.equal(b.prepare('select spent from permit').get().spent, 230);
    b.close();
  }
});
test('unsupported price, account, wire dimensions, excess continuations or unavailable admission send nothing', async (t) => {
  const db = new DatabaseSync(dbDir(t));
  assert.throws(() => issueFixture(db, { ...permit, inputRate: 0 }));
  issueFixture(db, permit);
  let calls = 0;
  for (const [c, w] of [
    [{ ...call, account: 'other' }, body],
    [{ ...call, segment: 9 }, body],
    [call, { ...body, tools: [] }],
    [call, { ...body, cache_control: {} }],
    [call, { ...body, messages: [{ role: 'user', content: [{ type: 'image' }] }] }],
    [call, { ...body, max_tokens: 11 }],
  ]) {
    await assert.rejects(
      dispatch(db, c, w, () => {
        calls++;
      }),
    );
  }
  db.close();
  await assert.rejects(
    dispatch(db, call, body, () => {
      calls++;
    }),
  );
  assert.equal(calls, 0);
});
test('budget spans both turns and all nine segments per turn; no reset after success', async (t) => {
  const db = new DatabaseSync(dbDir(t));
  t.onTestFinished(() => db.close());
  issueFixture(db, { ...permit, limit: 230 * 17 });
  let sends = 0;
  for (let turn = 1; turn <= 2; turn++)
    for (let segment = 0; segment <= 8; segment++) {
      const p = dispatch(db, { ...call, turn, segment }, body, () => {
        sends++;
        return ok();
      });
      if (turn === 2 && segment === 8) await assert.rejects(p);
      else await p;
    }
  assert.equal(sends, 17);
  assert.equal(db.prepare('select spent from permit').get().spent, 3910);
});
