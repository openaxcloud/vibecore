// Child-process preload for the local acceptance program. No remote transport.
import { createRequire } from 'node:module';
import { appendFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import pg from 'pg';
const require = createRequire(import.meta.url);
const prisma = createRequire(require.resolve('prisma/package.json'));
const { PGlite } = createRequire(prisma.resolve('@prisma/dev'))('@electric-sql/pglite');
const db = new PGlite();
await db.exec(await readFile(new URL('./001-enrollment.sql', import.meta.url), 'utf8'));
await db.exec("INSERT INTO qualification_member VALUES ('qa','org','p')");
await db.exec(
  "INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap,max_calls) VALUES ('qa','org','p','r',now()+interval '1 hour','haiku45-standard-usd-v1',240960,1)",
);
pg.Pool = class {
  on() {}
  query(sql, values) {
    return db.query(sql, values);
  }
};
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://fixture.svc.cluster.local/internal/qualification/messages')
    throw new Error('External network disabled');
  const proof = JSON.parse(init.body);
  const sum = (value) => createHash('sha256').update(value).digest('hex');
  const { rows } = await db.query('SELECT ticket_digest,body_digest,committed,calls FROM qualification_envelope');
  if (
    rows[0].ticket_digest !== sum(proof.ticket) ||
    rows[0].body_digest !== sum(proof.wire) ||
    Number(rows[0].committed) !== 240960 ||
    rows[0].calls.length !== 1
  )
    throw new Error('No matching reservation');
  await appendFile(process.env.QUALIFICATION_MOUNT + '/sends', '1\n');
  throw new Error('Synthetic lost response after dispatch');
};
