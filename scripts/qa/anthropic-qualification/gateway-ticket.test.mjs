// Offline protocol fixture. No provider, bearer credential, listener or product migration.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'vitest';
const require = createRequire(import.meta.url);
const prisma = createRequire(require.resolve('prisma/package.json'));
const { PGlite } = createRequire(prisma.resolve('@prisma/dev'))('@electric-sql/pglite');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('durable membership and one-use server ticket cover the exact reservation', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE member(actor text PRIMARY KEY, org text UNIQUE NOT NULL, project text UNIQUE NOT NULL);
      CREATE TABLE envelope(run text PRIMARY KEY, actor text REFERENCES member, pending text, active boolean NOT NULL);
      CREATE TABLE ticket(digest text PRIMARY KEY, run text REFERENCES envelope, slot text, body text,
        deadline timestamptz NOT NULL, used boolean DEFAULT false, UNIQUE(run,slot));
      INSERT INTO member VALUES ('a','o','p');
      INSERT INTO envelope VALUES ('r','a','turn1:0',true);
    `);
    // Only the trusted issuer generates bearer bytes. In product, issue inside the reservation transaction.
    const ticket = randomBytes(32);
    const body = hash('synthetic serialized SDK request');
    await db.query("INSERT INTO ticket VALUES ($1,'r','turn1:0',$2,now()+interval '30 seconds',false)", [
      hash(ticket),
      body,
    ]);
    // authenticatedPeer represents the result of mandatory service authentication, never request JSON.
    const dispatch = async (authenticatedPeer, scope, bodyDigest, credential) => {
      if (!authenticatedPeer || !credential) return false;
      const result = await db.query(
        `UPDATE ticket t SET used=true FROM envelope e, member m
        WHERE t.digest=$1 AND t.body=$2 AND t.run=$3 AND t.slot=$4 AND e.run=t.run AND e.pending=t.slot
        AND e.active AND e.actor=m.actor AND m.actor=$5 AND m.org=$6 AND m.project=$7
        AND t.deadline>now() AND NOT t.used RETURNING t.slot`,
        [hash(credential), bodyDigest, ...scope],
      );
      return result.rows.length === 1;
    };
    const scope = ['r', 'turn1:0', 'a', 'o', 'p'];
    assert.equal(await dispatch(false, scope, body, ticket), false);
    assert.equal(await dispatch(true, scope, body, undefined), false);
    for (const index of [0, 1, 2, 3, 4])
      assert.equal(
        await dispatch(
          true,
          scope.map((v, i) => (i === index ? 'other' : v)),
          body,
          ticket,
        ),
        false,
      );
    assert.equal(await dispatch(true, scope, hash('changed'), ticket), false);
    const results = await Promise.all([dispatch(true, scope, body, ticket), dispatch(true, scope, body, ticket)]);
    assert.deepEqual(results.sort(), [false, true]);
    await db.exec("UPDATE envelope SET pending='turn2:0'");
    const expired = randomBytes(32);
    await db.query("INSERT INTO ticket VALUES ($1,'r','turn2:0',$2,now()-interval '1 second',false)", [
      hash(expired),
      body,
    ]);
    assert.equal(await dispatch(true, ['r', 'turn2:0', 'a', 'o', 'p'], body, expired), false);
    await db.exec('DELETE FROM ticket; DELETE FROM envelope');
    assert.deepEqual((await db.query("SELECT actor FROM member WHERE project='p'")).rows, [{ actor: 'a' }]);
    assert.equal(await dispatch(true, scope, body, ticket), false);
  } finally {
    await db.close();
  }
});
