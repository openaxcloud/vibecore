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
