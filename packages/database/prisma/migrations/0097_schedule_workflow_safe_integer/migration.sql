-- Pending 0097 only. Fail before rewriting a busy or oversized table.
-- Keep any stricter session limits. PostgreSQL 16 times each statement separately.
-- Prisma sends this file as one simple-query batch (implicit transaction).
-- The second DO is itself atomic and refuses to run if the limits were lost.
DO $limits$
BEGIN
  IF current_setting('statement_timeout')::interval = interval '0'
     OR current_setting('statement_timeout')::interval > interval '1 second' THEN
    SET LOCAL statement_timeout = '1s';
  END IF;
  IF current_setting('lock_timeout')::interval = interval '0'
     OR current_setting('lock_timeout')::interval > interval '100 milliseconds' THEN
    SET LOCAL lock_timeout = '100ms';
  END IF;
END
$limits$;

DO $rewrite$
DECLARE
  total_bytes bigint;
BEGIN
  IF NOT (current_setting('statement_timeout')::interval > interval '0'
          AND current_setting('statement_timeout')::interval <= interval '1 second'
          AND current_setting('lock_timeout')::interval > interval '0'
          AND current_setting('lock_timeout')::interval <= interval '100 milliseconds') THEN
    RAISE EXCEPTION '0097 requires local statement and lock timeouts';
  END IF;
  LOCK TABLE "ScheduledTask" IN ACCESS EXCLUSIVE MODE NOWAIT;
  total_bytes := pg_total_relation_size('"ScheduledTask"'::regclass);
  IF total_bytes IS NULL OR total_bytes > 2097152 THEN
    RAISE EXCEPTION '0097 requires ScheduledTask including indexes and TOAST to fit in 2 MiB'
      USING ERRCODE = '54000';
  END IF;

  -- The IDE generates millisecond timestamps * 1000 plus a suffix. Both API
  -- generations read raw SQL rows as JSON numbers. int8 would surface a JS
  -- BigInt and break the previous API during rolling upgrades and rollback.
  -- Every integer in the checked interval is exact in binary64, including
  -- every existing int4. Reject fractional values, infinities and NaN.
  ALTER TABLE "ScheduledTask"
    ALTER COLUMN "workflowId" TYPE DOUBLE PRECISION,
    ADD CONSTRAINT "ScheduledTask_workflowId_safe"
      CHECK ("workflowId" BETWEEN -9007199254740991 AND 9007199254740991
         AND "workflowId" = trunc("workflowId"));
END
$rewrite$;
