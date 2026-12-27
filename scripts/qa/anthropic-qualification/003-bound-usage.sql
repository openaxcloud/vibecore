-- Qualification registry only. Historical aggregates have no inferred token counts.
BEGIN;
ALTER TABLE qualification_envelope
  ADD COLUMN canceled_unsent boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT canceled_before_dispatch CHECK (NOT canceled_unsent OR
    (permit_hash IS NOT NULL AND cardinality(calls)=0 AND pending IS NULL AND committed=0)),
  ADD COLUMN usage_input integer,
  ADD COLUMN usage_output integer,
  ADD CONSTRAINT exact_bound_usage CHECK (
    (usage_input IS NULL AND usage_output IS NULL) OR
    (usage_input IS NOT NULL AND usage_output IS NOT NULL AND measured_microusd IS NOT NULL
     AND usage_input BETWEEN 0 AND 200000 AND usage_output BETWEEN 0 AND 8192
     AND measured_microusd = usage_input + 5 * usage_output));
COMMIT;
