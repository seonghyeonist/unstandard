-- Boot-only binding, after control.sql and before role setup. Never modify an
-- existing control cluster. outer_deadline is the pinned provider pilot UTC ISO
-- deadline, supplied as a psql variable, never interpolated as raw SQL.
BEGIN;
INSERT INTO control.bootstrap_policy(singleton,outer_deadline)
 VALUES (true, :'outer_deadline'::timestamptz);
COMMIT;
