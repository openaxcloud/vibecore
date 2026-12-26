-- Apply once in a dedicated qualification database. Empty tables grant no permits.
BEGIN;
CREATE TABLE qualification_member (
  account text PRIMARY KEY CHECK (account <> ''),
  organization text UNIQUE NOT NULL CHECK (organization <> ''),
  project text UNIQUE NOT NULL CHECK (project <> ''),
  UNIQUE (account, organization, project)
);
CREATE TABLE qualification_envelope (
  account text PRIMARY KEY,
  organization text NOT NULL,
  project text NOT NULL,
  run text UNIQUE NOT NULL CHECK (run <> ''),
  expires timestamptz NOT NULL,
  tariff text NOT NULL,
  cap bigint NOT NULL CHECK (cap > 0),
  max_calls integer NOT NULL DEFAULT 1 CHECK (max_calls BETWEEN 1 AND 17),
  committed bigint NOT NULL DEFAULT 0 CHECK (committed BETWEEN 0 AND cap),
  pending text,
  ticket_digest text,
  body_digest text,
  ticket_until timestamptz,
  calls text[] NOT NULL DEFAULT '{}' CHECK (cardinality(calls) <= max_calls),
  turns text[] NOT NULL DEFAULT '{}' CHECK (cardinality(turns) <= 2),
  FOREIGN KEY (account, organization, project)
    REFERENCES qualification_member (account, organization, project)
);
COMMIT;
