-- Isolated qualification schema. Installing it does not enroll any producer.
CREATE SCHEMA admission_v1;
CREATE TABLE admission_v1.gate (
  singleton boolean PRIMARY KEY CHECK (singleton),
  accepting boolean NOT NULL,
  epoch bigint NOT NULL
);
INSERT INTO admission_v1.gate VALUES (true, true, 0);
CREATE TABLE admission_v1.operation (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('generation', 'queue')),
  scope uuid NOT NULL,
  revision uuid NOT NULL,
  epoch bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','finished'))
);

-- Both the gate transition and each registration lock the same singleton.
CREATE FUNCTION admission_v1.accept(op uuid, k text, s uuid, r uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE g admission_v1.gate%ROWTYPE; prev admission_v1.operation%ROWTYPE;
BEGIN
  SELECT * INTO STRICT g FROM admission_v1.gate WHERE singleton FOR UPDATE;
  SELECT * INTO prev FROM admission_v1.operation WHERE id = op;
  IF FOUND THEN
    IF (prev.kind, prev.scope, prev.revision) IS DISTINCT FROM (k,s,r) THEN
      RETURN 'conflict';
    END IF;
    RETURN 'existing';
  END IF;
  IF NOT g.accepting THEN RETURN 'closed'; END IF;
  INSERT INTO admission_v1.operation(id,kind,scope,revision,epoch) VALUES(op,k,s,r,g.epoch);
  RETURN 'accepted';
END $$;

-- Deployment IDs are existing application CUIDs. Only the payload fingerprint
-- is retained here: buildInput may contain private environment values.
CREATE TABLE admission_v1.deployment (
  id text PRIMARY KEY, project text NOT NULL, fingerprint text NOT NULL,
  envelope text, inspected timestamptz, outcome text NOT NULL DEFAULT 'pending'
    CHECK (outcome IN ('pending','running','READY','FAILED','CANCELED')),
  CHECK ((outcome IN ('pending','running')) = (envelope IS NOT NULL))
);
CREATE FUNCTION admission_v1.prepare_deployment(d text,p text,f text,e text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE opened boolean; prior admission_v1.deployment%ROWTYPE;
BEGIN
  SELECT accepting INTO STRICT opened FROM admission_v1.gate WHERE singleton FOR UPDATE;
  SELECT * INTO prior FROM admission_v1.deployment WHERE id=d;
  IF FOUND THEN
    IF prior.project=p AND prior.fingerprint=f THEN RETURN 'existing'; END IF;
    RETURN 'conflict';
  END IF;
  IF NOT opened THEN RETURN 'closed'; END IF;
  INSERT INTO admission_v1.deployment(id,project,fingerprint,envelope) VALUES(d,p,f,e);
  RETURN 'accepted';
END $$;

CREATE VIEW admission_v1.deploy_quiet AS
SELECT NOT accepting AND NOT EXISTS (
  SELECT FROM admission_v1.deployment WHERE outcome IN ('pending','running')
) AND NOT EXISTS (
  SELECT FROM admission_v1.operation WHERE state <> 'finished'
) AS quiet FROM admission_v1.gate WHERE singleton;

CREATE FUNCTION admission_v1.guard_reopening() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF new.accepting AND NOT old.accepting AND NOT (SELECT quiet FROM admission_v1.deploy_quiet) THEN
    RAISE EXCEPTION 'ADMISSION_NOT_QUIET';
  END IF;
  RETURN new;
END $$;
CREATE TRIGGER guard_reopening BEFORE UPDATE ON admission_v1.gate
FOR EACH ROW EXECUTE FUNCTION admission_v1.guard_reopening();

-- Claim before the relay can acknowledge the web process. Loss of that reply
-- must never make a paid call eligible for queue recovery.
CREATE FUNCTION admission_v1.start_turn(op uuid, project uuid, fingerprint uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE decision text;
BEGIN
  decision := admission_v1.accept(op,'generation',project,fingerprint);
  IF decision = 'accepted' THEN
    UPDATE admission_v1.operation SET state='running' WHERE id=op AND state='pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'GENERATION_CLAIM_UNCONFIRMED'; END IF;
  END IF;
  RETURN decision;
END $$;

-- Observe dispatch boundaries; a returned JS promise is not a downstream commit.
CREATE TABLE admission_v1.generation_effect (
  operation uuid NOT NULL REFERENCES admission_v1.operation(id),
  sequence integer NOT NULL CHECK(sequence > 0),
  kind text NOT NULL CHECK(kind IN ('tool-dispatch','accounting','provider-metric','transcript','agent-memory','workspace-file')),
  dispatch uuid UNIQUE DEFAULT gen_random_uuid(),
  claimed boolean NOT NULL DEFAULT false,
  payload_hash text,
  message_key text,
  actor_key text,
  file_identity jsonb,
  CHECK ((kind='workspace-file') = (file_identity IS NOT NULL)),
  CHECK ((kind IN ('transcript','agent-memory')) = (payload_hash IS NOT NULL AND message_key IS NOT NULL AND actor_key IS NOT NULL)),
  PRIMARY KEY(operation,sequence)
);

CREATE FUNCTION admission_v1.claim_cron(op uuid, target uuid, payload uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE admission_v1.operation SET state='running'
    WHERE id=op AND kind='queue' AND scope=target AND revision=payload AND state='pending';
  RETURN FOUND;
END $$;

-- Qualification only. Inventory and fence receipts must be supplied by an
-- independent authority that owns the write fence, never by the web request.
CREATE TABLE admission_v1.writer_inventory (
  incarnation uuid PRIMARY KEY,
  role text NOT NULL CHECK(role IN ('web','cli','worker','legacy','terminal','descendant')),
  last_seen timestamptz NOT NULL
);
CREATE TABLE admission_v1.operation_writer (
  operation uuid PRIMARY KEY REFERENCES admission_v1.operation,
  incarnation uuid NOT NULL REFERENCES admission_v1.writer_inventory,
  UNIQUE(operation,incarnation)
);
CREATE TABLE admission_v1.freeze_inventory (
  epoch bigint NOT NULL,
  authority text NOT NULL CHECK(authority IN ('writer-authority','terminal-authority')),
  receipt uuid NOT NULL UNIQUE,
  PRIMARY KEY(epoch,authority)
);
CREATE TABLE admission_v1.writer_fence (
  incarnation uuid NOT NULL REFERENCES admission_v1.writer_inventory,
  epoch bigint NOT NULL,
  receipt uuid NOT NULL UNIQUE,
  PRIMARY KEY(incarnation,epoch)
);
CREATE TABLE admission_v1.operation_seal (
  operation uuid PRIMARY KEY,
  incarnation uuid NOT NULL,
  epoch bigint NOT NULL,
  receipt uuid NOT NULL UNIQUE,
  FOREIGN KEY(operation,incarnation) REFERENCES admission_v1.operation_writer(operation,incarnation),
  FOREIGN KEY(incarnation,epoch) REFERENCES admission_v1.writer_fence(incarnation,epoch)
);
ALTER TABLE admission_v1.generation_effect ADD UNIQUE(operation,sequence,kind);
CREATE TABLE admission_v1.effect_ack (
  operation uuid NOT NULL,
  sequence integer NOT NULL,
  kind text NOT NULL,
  receipt uuid NOT NULL UNIQUE,
  PRIMARY KEY(operation,sequence),
  FOREIGN KEY(operation,sequence,kind) REFERENCES admission_v1.generation_effect(operation,sequence,kind)
);
CREATE FUNCTION admission_v1.bind_writer(op uuid, who uuid, role_name text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM admission_v1.operation WHERE id=op AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM admission_v1.operation_writer WHERE operation=op) THEN
    RETURN false;
  END IF;
  INSERT INTO admission_v1.writer_inventory VALUES(who,role_name,clock_timestamp())
    ON CONFLICT(incarnation) DO UPDATE SET last_seen=excluded.last_seen
      WHERE writer_inventory.role=excluded.role;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO admission_v1.operation_writer VALUES(op,who);
  RETURN true;
END $$;

-- Serialise opening another effect with sealing the producer set of that turn.
CREATE FUNCTION admission_v1.check_effect_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM admission_v1.operation WHERE id=NEW.operation AND state='running' FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT FROM admission_v1.operation_seal WHERE operation=NEW.operation) THEN
    RAISE EXCEPTION 'EFFECT_REGISTRATION_CLOSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_effect_open BEFORE INSERT ON admission_v1.generation_effect
FOR EACH ROW EXECUTE FUNCTION admission_v1.check_effect_open();
CREATE FUNCTION admission_v1.check_seal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM admission_v1.gate WHERE NOT accepting AND epoch=NEW.epoch FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FREEZE_EPOCH_UNCONFIRMED'; END IF;
  PERFORM 1 FROM admission_v1.operation WHERE id=NEW.operation AND state='running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OPERATION_NOT_RUNNING'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_seal BEFORE INSERT ON admission_v1.operation_seal
FOR EACH ROW EXECUTE FUNCTION admission_v1.check_seal();
CREATE FUNCTION admission_v1.finish_observed(op uuid, frozen bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM admission_v1.gate WHERE NOT accepting AND epoch=frozen FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM admission_v1.operation WHERE id=op FOR UPDATE;
  IF NOT EXISTS (SELECT FROM admission_v1.operation_seal WHERE operation=op AND epoch=frozen)
    OR EXISTS (SELECT FROM admission_v1.generation_effect e WHERE e.operation=op AND NOT EXISTS
      (SELECT FROM admission_v1.effect_ack a WHERE a.operation=e.operation AND a.sequence=e.sequence))
    THEN RETURN false; END IF;
  UPDATE admission_v1.operation SET state='finished' WHERE id=op AND state IN ('running','finished');
  RETURN FOUND;
END $$;
-- New contact invalidates an already-collected census. Expiry NEVER removes a writer.
CREATE FUNCTION admission_v1.invalidate_census() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE frozen bigint;
BEGIN
  SELECT epoch INTO frozen FROM admission_v1.gate WHERE NOT accepting AND singleton FOR SHARE;
  IF FOUND THEN
    DELETE FROM admission_v1.freeze_inventory WHERE epoch=frozen;
    -- A writer previously fenced in this epoch cannot report activity without
    -- invalidating that fence. Require a different epoch for a new qualification.
    IF EXISTS (SELECT FROM admission_v1.writer_fence WHERE incarnation=NEW.incarnation AND epoch=frozen) THEN
      INSERT INTO admission_v1.broken_fence VALUES(frozen,NEW.incarnation) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TABLE admission_v1.broken_fence (
  epoch bigint NOT NULL, incarnation uuid NOT NULL REFERENCES admission_v1.writer_inventory,
  PRIMARY KEY(epoch,incarnation)
);
CREATE TRIGGER invalidate_census AFTER INSERT OR UPDATE ON admission_v1.writer_inventory
FOR EACH ROW EXECUTE FUNCTION admission_v1.invalidate_census();
CREATE VIEW admission_v1.writer_verdict AS
SELECT (SELECT quiet FROM admission_v1.deploy_quiet)
  AND NOT EXISTS (SELECT FROM admission_v1.broken_fence WHERE epoch=g.epoch)
  AND NOT EXISTS (SELECT FROM admission_v1.operation o WHERE NOT EXISTS
    (SELECT FROM admission_v1.operation_seal s WHERE s.operation=o.id))
  AND NOT EXISTS (SELECT FROM admission_v1.generation_effect e WHERE NOT EXISTS
    (SELECT FROM admission_v1.effect_ack a WHERE a.operation=e.operation AND a.sequence=e.sequence))
  AND (SELECT count(*) FROM admission_v1.freeze_inventory WHERE epoch=g.epoch)=2
  AND NOT EXISTS (SELECT FROM admission_v1.writer_inventory w WHERE NOT EXISTS
    (SELECT FROM admission_v1.writer_fence f WHERE f.incarnation=w.incarnation AND f.epoch=g.epoch))
  AS qualified FROM admission_v1.gate g WHERE singleton;

CREATE FUNCTION admission_v1.start_bound_turn(op uuid, project uuid, fingerprint uuid, producer uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE decision text;
BEGIN
  decision:=admission_v1.start_turn(op,project,fingerprint);
  IF decision='accepted' AND NOT admission_v1.bind_writer(op,producer,'web') THEN
    RAISE EXCEPTION 'WRITER_UNCONFIRMED';
  END IF;
  RETURN decision;
END $$;
CREATE FUNCTION admission_v1.claim_bound_cron(op uuid, target uuid, payload uuid, worker uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF NOT admission_v1.claim_cron(op,target,payload) THEN RETURN false; END IF;
  IF NOT admission_v1.bind_writer(op,worker,'worker') THEN RAISE EXCEPTION 'WRITER_UNCONFIRMED'; END IF;
  RETURN true;
END $$;

-- A recovering producer may transmit an existing envelope. Its incarnation
-- must therefore enter the census even when registration returns 'existing'.
CREATE TABLE admission_v1.cli_producer (
  operation uuid NOT NULL REFERENCES admission_v1.operation,
  incarnation uuid NOT NULL REFERENCES admission_v1.writer_inventory,
  PRIMARY KEY(operation,incarnation)
);
CREATE FUNCTION admission_v1.accept_from_cli(op uuid,target uuid,payload uuid,producer uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE decision text;
BEGIN
  decision:=admission_v1.accept(op,'queue',target,payload);
  IF decision IN ('accepted','existing') THEN
    INSERT INTO admission_v1.writer_inventory VALUES(producer,'cli',clock_timestamp())
      ON CONFLICT(incarnation) DO UPDATE SET last_seen=excluded.last_seen WHERE writer_inventory.role='cli';
    IF NOT FOUND THEN RAISE EXCEPTION 'CLI_PRODUCER_UNCONFIRMED'; END IF;
    INSERT INTO admission_v1.cli_producer VALUES(op,producer) ON CONFLICT DO NOTHING;
  END IF;
  RETURN decision;
END $$;

-- The three names are the queues opened by services/worker/src/index.ts.
-- This local registry records observations, never a capability to reopen.
CREATE TABLE admission_v1.queue_observation (
  epoch bigint NOT NULL,
  queue text NOT NULL CHECK(queue IN ('deploy-jobs','workspace-jobs','enterprise-jobs')),
  waiting bigint NOT NULL CHECK(waiting>=0), active bigint NOT NULL CHECK(active>=0),
  delayed bigint NOT NULL CHECK(delayed>=0), paused bigint NOT NULL CHECK(paused>=0),
  prioritized bigint NOT NULL CHECK(prioritized>=0), waiting_children bigint NOT NULL CHECK(waiting_children>=0),
  repeatable bigint NOT NULL CHECK(repeatable>=0), observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(epoch,queue)
);
CREATE VIEW admission_v1.queue_verdict AS
SELECT (SELECT count(*)=3 AND bool_and(greatest(waiting,active,delayed,paused,prioritized,waiting_children,repeatable)=0)
  FROM admission_v1.queue_observation q WHERE q.epoch=g.epoch) IS TRUE AS observed_empty,
  -- Even three zero samples do not fence a legacy Redis writer. No collector
  -- in this qualification can establish a fence that survives until reopen.
  FALSE AS producer_fence_proven
FROM admission_v1.gate g WHERE singleton;
CREATE VIEW admission_v1.freeze_verdict AS
SELECT w.qualified AND EXISTS (SELECT FROM admission_v1.writer_inventory)
  AND q.observed_empty AND q.producer_fence_proven AS qualified
FROM admission_v1.writer_verdict w CROSS JOIN admission_v1.queue_verdict q;

-- Once a writer is enrolled the old queue-only predicate cannot reopen the gate.
CREATE FUNCTION admission_v1.guard_writer_reopening() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.accepting AND NOT OLD.accepting
    AND (SELECT qualified FROM admission_v1.freeze_verdict) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'WRITER_FENCE_UNCONFIRMED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_writer_reopening BEFORE UPDATE ON admission_v1.gate
FOR EACH ROW EXECUTE FUNCTION admission_v1.guard_writer_reopening();
