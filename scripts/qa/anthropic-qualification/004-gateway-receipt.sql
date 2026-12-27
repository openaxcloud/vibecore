-- Dedicated one-send registry. Apply while admissions are closed. Do not
-- upgrade a live permit or reinterpret a historical terminal row.
BEGIN;
LOCK TABLE qualification_envelope IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM qualification_envelope WHERE permit_hash IS NOT NULL) THEN
    RAISE EXCEPTION 'QUALIFICATION_FRESH_BOUND_REGISTRY_REQUIRED';
  END IF;
END $$;
ALTER TABLE qualification_envelope ADD COLUMN consumed_digest text,
  ADD CONSTRAINT qualification_bound_claim CHECK (permit_hash IS NULL OR ticket_digest IS NULL OR
    (ticket_digest ~ '^[0-9a-f]{64}$' AND body_digest IS NOT NULL AND body_digest ~ '^[0-9a-f]{64}$'
     AND NOT canceled_unsent AND committed=240960 AND cardinality(calls)=1 AND calls[1] IS NOT NULL
     AND ticket_until IS NOT NULL AND ticket_until<=permit_expires
     AND (pending IS NOT DISTINCT FROM calls[1] OR (pending IS NULL AND measured_microusd IS NOT NULL)))),
  ADD CONSTRAINT qualification_gateway_receipt CHECK (
    consumed_digest IS NULL OR (permit_hash IS NOT NULL AND ticket_digest IS NOT NULL
    AND consumed_digest=ticket_digest AND (pending IS NOT NULL OR measured_microusd IS NOT NULL))),
  ADD CONSTRAINT qualification_terminal_requires_gateway CHECK (
    permit_hash IS NULL OR measured_microusd IS NULL OR consumed_digest IS NOT NULL);
CREATE FUNCTION qualification_freeze_bound_ticket() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.permit_hash IS NOT NULL AND (NEW.permit_hash IS DISTINCT FROM OLD.permit_hash OR
    (OLD.canceled_unsent AND NOT NEW.canceled_unsent) OR
    (OLD.ticket_digest IS NOT NULL AND ROW(NEW.ticket_digest,NEW.body_digest,NEW.ticket_until,
      NEW.calls,NEW.turns,NEW.committed,NEW.permit_expires,NEW.canceled_unsent) IS DISTINCT FROM
      ROW(OLD.ticket_digest,OLD.body_digest,OLD.ticket_until,
      OLD.calls,OLD.turns,OLD.committed,OLD.permit_expires,OLD.canceled_unsent)) OR
    (OLD.ticket_digest IS NOT NULL AND NEW.pending IS DISTINCT FROM OLD.pending AND NOT (
      NEW.pending IS NULL AND OLD.pending IS NOT NULL AND OLD.consumed_digest IS NOT NULL
      AND OLD.measured_microusd IS NULL AND NEW.measured_microusd IS NOT NULL)) OR
    (OLD.consumed_digest IS NOT NULL AND NEW.consumed_digest IS DISTINCT FROM OLD.consumed_digest) OR
    (OLD.measured_microusd IS NOT NULL AND ROW(NEW.measured_microusd,NEW.usage_input,NEW.usage_output)
      IS DISTINCT FROM ROW(OLD.measured_microusd,OLD.usage_input,OLD.usage_output))) THEN
    RAISE EXCEPTION 'QUALIFICATION_IMMUTABLE_TICKET';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER qualification_freeze_ticket BEFORE UPDATE ON qualification_envelope
FOR EACH ROW EXECUTE FUNCTION qualification_freeze_bound_ticket();
COMMIT;
