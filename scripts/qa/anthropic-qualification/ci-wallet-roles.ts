// Only the disposable CI service may provision these short-lived LOGIN roles.
// Role names and passwords are generated here, never read from app configuration or logged.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { validateCiDatabaseTarget } from '../database-restore-ci.js';

export async function openWalletRole(admin: Client, schema: string, grants: string[]) {
  const url = validateCiDatabaseTarget(process.env);
  assert.match(schema, /^(public|qualification_[a-f0-9]{32})$/);
  const [server] = (
    await admin.query("SELECT current_setting('server_version_num')::int / 10000 AS major, current_database() AS db")
  ).rows;
  assert.equal(server.major, 16);
  assert.equal(server.db, 'vibecore');
  const role = 'walletqa_' + randomBytes(12).toString('hex');
  const password = randomBytes(32).toString('hex');
  await admin.query(
    `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
  );
  await admin.query('GRANT USAGE ON SCHEMA ' + schema + ' TO ' + role);
  for (const grant of grants) await admin.query('GRANT ' + grant + ' TO ' + role);
  url.username = role;
  url.password = password;
  const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
  await client.connect();
  try {
    await client.query('SET search_path TO ' + schema);
    const [identity] = (
      await client.query(`SELECT current_user AS name,session_user AS login,pg_backend_pid() AS pid,
      rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS privileged
      FROM pg_roles WHERE rolname=current_user`)
    ).rows;
    assert.equal(identity.name, role);
    assert.equal(identity.login, role);
    assert.equal(identity.privileged, false);
    return { role, client, url: url.href, pid: Number(identity.pid) };
  } catch (error) {
    await client.end();
    throw error;
  }
}

export const walletGrants = [
  'SELECT ON "CreditWallet","CreditLedger","CreditReservation","AgentCheckpoint","CreditPack"',
  'UPDATE ON "CreditWallet","CreditPack","CreditReservation"',
  'INSERT ON "CreditWallet","CreditLedger","CreditReservation","AgentCheckpoint"',
];
