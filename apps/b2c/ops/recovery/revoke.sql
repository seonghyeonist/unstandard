-- Only after control evidence is exported. Commit access withdrawal before killing sessions.
BEGIN;
DO $$
DECLARE g text; u text;
BEGIN
 IF current_database()<>'unstandard_control' OR to_regclass('control.jobs') IS NULL THEN
   RAISE EXCEPTION 'control cluster required';
 END IF;
 FOREACH g IN ARRAY ARRAY['planner','approver','runner','observer','mail','gateway'] LOOP
   u:='synthetic_'||g;
   EXECUTE format('ALTER ROLE %I NOLOGIN PASSWORD NULL',u);
   EXECUTE format('REVOKE %I FROM %I','v12_'||g,u);
   EXECUTE format('REVOKE CONNECT ON DATABASE unstandard_control FROM %I',u);
 END LOOP;
END $$;
COMMIT;
DO $$
DECLARE p integer;
BEGIN
 FOR p IN SELECT pid FROM pg_stat_activity WHERE usename ~ '^synthetic_(planner|approver|runner|observer|mail|gateway)$' LOOP
   IF NOT pg_terminate_backend(p,5000) THEN RAISE EXCEPTION 'session termination unconfirmed'; END IF;
 END LOOP;
END $$;
