-- Local qualification only. Stop enrolled producers, workers and the reaper
-- before rollback; this check cannot establish their absence.
BEGIN;
LOCK TABLE admission_v1.gate, admission_v1.operation, admission_v1.deployment IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT quiet FROM admission_v1.deploy_quiet) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ROLLBACK_REQUIRES_CLOSED_QUIET_GATE';
  END IF;
END $$;
DROP VIEW admission_v1.deploy_quiet;
DROP TRIGGER guard_reopening ON admission_v1.gate;
DROP FUNCTION admission_v1.guard_reopening();
DROP FUNCTION admission_v1.prepare_deployment(text,text,text,text);
DROP FUNCTION admission_v1.claim_cron(uuid,uuid,uuid);
DROP FUNCTION admission_v1.start_turn(uuid,uuid,uuid);
DROP FUNCTION admission_v1.accept(uuid,text,uuid,uuid);
DROP TABLE admission_v1.generation_effect;
DROP TABLE admission_v1.deployment, admission_v1.operation, admission_v1.gate;
DROP SCHEMA admission_v1;
COMMIT;
