-- Dedicated, isolated database only. Preserve rows across rollback.
BEGIN;
ALTER TABLE qualification_envelope
  ADD COLUMN permit_hash text UNIQUE CHECK (length(permit_hash)=64),
  ADD COLUMN permit_expires timestamptz,
  ADD COLUMN measured_microusd integer CHECK (measured_microusd BETWEEN 0 AND 240960),
  ADD CONSTRAINT bound_send_shape CHECK ((permit_hash IS NULL) = (permit_expires IS NULL)
    AND (permit_hash IS NULL OR max_calls=1)
    AND (measured_microusd IS NULL OR (permit_hash IS NOT NULL AND pending IS NULL AND cardinality(calls)=1)));
COMMIT;
