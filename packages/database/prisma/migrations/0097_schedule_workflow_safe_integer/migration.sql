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
