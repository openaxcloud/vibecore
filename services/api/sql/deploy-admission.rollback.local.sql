-- Local qualification only. Stop enrolled producers, workers and the reaper
-- before rollback; this check cannot establish their absence.
BEGIN;
LOCK TABLE admission_v1.gate, admission_v1.operation, admission_v1.deployment IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT quiet FROM admission_v1.deploy_quiet) IS DISTINCT FROM true OR
    (SELECT qualified FROM admission_v1.freeze_verdict) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'ROLLBACK_REQUIRES_CLOSED_QUIET_GATE';
  END IF;
END $$;
DROP TRIGGER guard_writer_reopening ON admission_v1.gate;
DROP FUNCTION admission_v1.guard_writer_reopening();
DROP VIEW admission_v1.freeze_verdict;
DROP VIEW admission_v1.writer_verdict, admission_v1.queue_verdict;
DROP TABLE admission_v1.queue_observation;
DROP TRIGGER invalidate_census ON admission_v1.writer_inventory;
DROP FUNCTION admission_v1.invalidate_census();
DROP TABLE admission_v1.broken_fence;
DROP FUNCTION admission_v1.finish_observed(uuid,bigint);
DROP TRIGGER check_seal ON admission_v1.operation_seal;
DROP FUNCTION admission_v1.check_seal();
DROP TRIGGER check_effect_open ON admission_v1.generation_effect;
DROP FUNCTION admission_v1.check_effect_open();
DROP FUNCTION admission_v1.start_bound_turn(uuid,uuid,uuid,uuid);
DROP FUNCTION admission_v1.claim_bound_cron(uuid,uuid,uuid,uuid);
DROP FUNCTION admission_v1.bind_writer(uuid,uuid,text);
DROP FUNCTION admission_v1.accept_from_cli(uuid,uuid,uuid,uuid);
DROP TABLE admission_v1.cli_producer;
DROP TABLE admission_v1.effect_ack, admission_v1.operation_seal, admission_v1.writer_fence,
  admission_v1.freeze_inventory, admission_v1.operation_writer, admission_v1.writer_inventory;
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
