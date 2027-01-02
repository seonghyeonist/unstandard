-- Install once, as a separate owner on an independent PostgreSQL cluster.
-- Grant only USAGE on outer_guard and INSERT on both tables to the writer.
BEGIN;
CREATE SCHEMA outer_guard;
REVOKE ALL ON SCHEMA outer_guard FROM PUBLIC;
CREATE TABLE outer_guard.claims (
  target text PRIMARY KEY CHECK (target ~ '^(srv|crn|dsk|rgc)-[a-z0-9]{20}$'),
  manifest text NOT NULL CHECK (manifest ~ '^[0-9a-f]{64}$'),
  gate text NOT NULL CHECK (gate ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE outer_guard.observations (
  target text NOT NULL CHECK (target ~ '^(srv|crn|dsk|rgc)-[a-z0-9]{20}$'),
  manifest text NOT NULL CHECK (manifest ~ '^[0-9a-f]{64}$'),
  proof text NOT NULL CHECK (proof ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(target,manifest,proof)
);
REVOKE ALL ON ALL TABLES IN SCHEMA outer_guard FROM PUBLIC;
COMMIT;
