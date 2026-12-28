import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const migration = '0097_schedule_workflow_safe_integer';

const indexes = [
  'ScheduledTask_pkey',
  'ScheduledTask_enabled_nextRunAt_idx',
  'ScheduledTask_projectId_idx',
  'ScheduledTask_organizationId_idx',
  'ScheduledTask_projectId_kind_workflowId_key',
];

async function inspect(client, checksum) {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '2s'");
  await client.query("SET LOCAL lock_timeout = '100ms'");

  const one = async (sql, params) => (await client.query(sql, params)).rows[0];

  const state = await one(`SELECT current_schema() = 'public' AND NOT pg_is_in_recovery()
       AND current_setting('transaction_read_only') = 'on' AS ready,
       to_regclass('public."_prisma_migrations"') IS NOT NULL AS journal,
       to_regclass('public."ScheduledTask"') IS NOT NULL AS tasks`);

  if (!state.ready) {
    return 'target';
  }

  if (!state.journal) {
    // Preserve a first installation, never infer a fresh database from missing history alone.
    const fresh = await one(`SELECT NOT EXISTS (
      SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relkind IN ('r','p','v','m','f','S')) AS empty`);
    return fresh.empty && !state.tasks ? null : 'history';
  }

  const history = await one(
    `SELECT
    count(*) FILTER (WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS applied,
    count(*) FILTER (WHERE migration_name = '0096_workspace_completed_start'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS previous,
    count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
    count(*) FILTER (WHERE left(migration_name, 5) = '0097_' AND
      (migration_name <> $1 OR checksum IS DISTINCT FROM $2))::int AS mismatch
    FROM public."_prisma_migrations"`,
    [migration, checksum],
  );

  if (history.mismatch) {
    return 'checksum';
  }

  if (history.failed || history.applied > 1 || history.previous !== 1 || !state.tasks) {
    return 'history';
  }

  const shape = await one(`SELECT a.atttypid = 'int4'::regtype AS narrow,
    a.atttypid = 'float8'::regtype AS wide,
    EXISTS (SELECT FROM pg_constraint WHERE conrelid = t.oid AND contype='c' AND convalidated
      AND conname='ScheduledTask_workflowId_safe') AS guarded
    FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE t.oid='public."ScheduledTask"'::regclass AND t.relkind='r'
      AND a.attname='workflowId' AND NOT a.attisdropped`);

  if (history.applied === 1) {
    return shape?.wide && shape.guarded ? null : 'schema';
  }

  if (!shape?.narrow || shape.guarded) {
    return 'schema';
  }

  const check = await one(`WITH target AS (
      SELECT oid, reltoastrelid FROM pg_class WHERE oid='public."ScheduledTask"'::regclass
    ), relations AS (
      SELECT oid FROM target UNION SELECT reltoastrelid FROM target
      UNION SELECT indexrelid FROM pg_index, target WHERE indrelid IN (target.oid, target.reltoastrelid)
    )
    SELECT NOT EXISTS (SELECT FROM pg_locks WHERE locktype='relation'
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND pid IS DISTINCT FROM pg_backend_pid() AND relation IN (SELECT oid FROM relations)) AS free,
      (SELECT count(*)::int FROM pg_index WHERE indrelid=target.oid) AS index_count,
      (SELECT array_agg(c.relname::text) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE i.indrelid=target.oid AND i.indisvalid AND i.indisready AND i.indislive) AS names,
      pg_total_relation_size(target.oid) BETWEEN 1 AND 2097152 AS fits FROM target`);

  if (!check?.free) {
    return 'lock';
  }

  if (check.index_count !== indexes.length || !indexes.every((name) => check.names?.includes(name))) {
    return 'indexes';
  }

  return check.fits ? null : 'size';
}

async function preflight() {
  const checksum = createHash('sha256')
    .update(readFileSync(join(process.argv[2], 'prisma/migrations', migration, 'migration.sql')))
    .digest('hex');

  const url = new URL(process.env.DATABASE_URL);

  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !url.hostname ||
    url.pathname.length < 2 ||
    url.searchParams.getAll('schema').some((schema) => schema !== 'public') ||
    [...url.searchParams.keys()].some(
      (key) =>
        !['schema', 'connection_limit', 'pool_timeout', 'connect_timeout', 'sslmode', 'application_name'].includes(key),
    )
  ) {
    return 'target';
  }

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });

  client.on('error', () => {
    process.exitCode = 1;
  });

  try {
    await client.connect();
    return await inspect(client, checksum);
  } finally {
    // Disconnect rolls back the read-only transaction and releases all locks.
    await client.end();
  }
}

// Never log the connection string, driver exceptions, SQL rows or migration checksums.
const failure = await preflight().catch(() => 'unavailable');

if (failure) {
  console.error('0097 preflight refused: ' + failure);
  process.exitCode = 1;
}
