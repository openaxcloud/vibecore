// Offline qualification contract. send is supplied only by synthetic tests.
// Rates are integer microunits of a single currency per million tokens.
import assert from 'node:assert/strict';

function positive(n) {
  assert.ok(Number.isSafeInteger(n) && n > 0);
}
function exactKeys(value, keys) {
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort());
}
function charge(tokens, rate) {
  return (BigInt(tokens) * BigInt(rate) + 999999n) / 1000000n;
}

export function issueFixture(db, p) {
  for (const k of ['context', 'output', 'inputRate', 'outputRate', 'limit', 'expires']) positive(p[k]);
  assert.ok(p.expires > Date.now());
  for (const k of ['account', 'project', 'run', 'model']) assert.ok(typeof p[k] === 'string' && p[k].length);
  db.exec(`CREATE TABLE IF NOT EXISTS permit (
    account TEXT PRIMARY KEY, project TEXT NOT NULL, run TEXT UNIQUE NOT NULL, model TEXT NOT NULL,
    context INTEGER NOT NULL, output INTEGER NOT NULL, inputRate INTEGER NOT NULL, outputRate INTEGER NOT NULL,
    cap INTEGER NOT NULL, expires INTEGER NOT NULL, spent INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS reservation (
      run TEXT NOT NULL, turn INTEGER NOT NULL, segment INTEGER NOT NULL, state TEXT NOT NULL, amount INTEGER NOT NULL,
      PRIMARY KEY(run,turn,segment));`);
  db.prepare(
    'INSERT INTO permit(account,project,run,model,context,output,inputRate,outputRate,cap,expires) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(p.account, p.project, p.run, p.model, p.context, p.output, p.inputRate, p.outputRate, p.limit, p.expires);
}

export async function dispatch(db, identity, body, send) {
  const { account, project, run, turn, segment } = identity;
  assert.ok([1, 2].includes(turn) && Number.isInteger(segment) && segment >= 0 && segment <= 8);
  // Freeze exactly what would be sent before reservation. No headers, SDK retries or network implementation here.
  const wire = JSON.stringify(body);
  const w = JSON.parse(wire);
  exactKeys(w, ['model', 'max_tokens', 'messages']);
  assert.ok(Array.isArray(w.messages) && w.messages.length);
  for (const m of w.messages) {
    exactKeys(m, ['role', 'content']);
    assert.ok(['user', 'assistant'].includes(m.role) && typeof m.content === 'string');
  }
  positive(w.max_tokens);
  db.exec('BEGIN IMMEDIATE');
  let p;
  try {
    p = db.prepare('SELECT * FROM permit WHERE account=? AND project=? AND run=?').get(account, project, run);
    assert.ok(p && !p.blocked && Date.now() < p.expires && p.model === w.model && w.max_tokens <= p.output);
    // Full verified billable input window; a byte or character estimate cannot lower the reservation.
    const amount = charge(p.context, p.inputRate) + charge(w.max_tokens, p.outputRate);
    assert.ok(amount <= BigInt(p.cap) - BigInt(p.spent));
    assert.ok(!db.prepare("SELECT 1 FROM reservation WHERE run=? AND state!='complete'").get(run));
    db.prepare("INSERT INTO reservation VALUES(?,?,?,'pending',?)").run(run, turn, segment, Number(amount));
    db.prepare('UPDATE permit SET spent=spent+? WHERE run=?').run(Number(amount), run);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  try {
    const usage = await send(wire);
    exactKeys(usage, ['input_tokens', 'output_tokens']);
    for (const [used, max] of [
      [usage.input_tokens, p.context],
      [usage.output_tokens, w.max_tokens],
    ]) {
      assert.ok(Number.isSafeInteger(used) && used >= 0 && used <= max);
    }
    const changed = db
      .prepare("UPDATE reservation SET state='complete' WHERE run=? AND turn=? AND segment=? AND state='pending'")
      .run(run, turn, segment).changes;
    assert.equal(changed, 1);
  } catch (err) {
    // Pending already blocks admission if this update fails or the process dies.
    db.prepare('UPDATE permit SET blocked=1 WHERE run=?').run(run);
    throw err;
  }
}
