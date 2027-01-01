import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('un feuillet conserve son texte, sa demande d’arrêt et une clôture unique', async (t) => {
  const root = await mkdtemp('/tmp/folio-test-');
  t.after(() => rm(root, { recursive: true, force: true }));

  async function openOnce(check: (db: PGlite) => Promise<void>) {
    const db = new PGlite(join(root, 'store'));
    try {
      await check(db);
    } finally {
      await db.close();
    }
  }

  const note = 'Page 3 — le jardin bleu';
  await openOnce(async (db) => {
    await db.exec(`
      CREATE TABLE folio (id int PRIMARY KEY, note text NOT NULL, stop_requested boolean NOT NULL DEFAULT false);
      CREATE TABLE closing (folio_id int PRIMARY KEY REFERENCES folio, outcome text NOT NULL);
    `);
    await db.query('INSERT INTO folio (id, note) VALUES (1, $1)', [note]);
    await db.exec('UPDATE folio SET stop_requested = true WHERE id = 1');
  });

  const finish = `
    INSERT INTO closing (folio_id, outcome)
    SELECT id, 'arrêté' FROM folio WHERE id = 1 AND stop_requested
    ON CONFLICT (folio_id) DO NOTHING RETURNING folio_id
  `;
  const expected = [{ folio_id: 1, outcome: 'arrêté' }];
  await openOnce(async (db) => {
    assert.deepEqual((await db.query('SELECT * FROM folio')).rows, [{ id: 1, note, stop_requested: true }]);
    assert.deepEqual((await db.query('SELECT * FROM closing')).rows, []);
    assert.deepEqual((await db.query(finish)).rows, [{ folio_id: 1 }]);
  });

  await openOnce(async (db) => {
    assert.deepEqual((await db.query('SELECT * FROM closing')).rows, expected);
    assert.deepEqual((await db.query(finish)).rows, []);
    assert.deepEqual((await db.query('SELECT * FROM closing')).rows, expected);
  });
});
