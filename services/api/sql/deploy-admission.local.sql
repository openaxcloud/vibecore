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
  kind text NOT NULL CHECK(kind IN ('tool-dispatch','accounting')),
  PRIMARY KEY(operation,sequence)
);

CREATE FUNCTION admission_v1.claim_cron(op uuid, target uuid, payload uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE admission_v1.operation SET state='running'
    WHERE id=op AND kind='queue' AND scope=target AND revision=payload AND state='pending';
  RETURN FOUND;
END $$;
