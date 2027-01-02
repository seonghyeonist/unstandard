-- Dedicated fresh cluster only, after control.sql. No embedded passwords.
BEGIN;
DO $$
DECLARE g text; u text;
BEGIN
 IF current_database()<>'unstandard_control' OR to_regclass('control.jobs') IS NULL THEN
   RAISE EXCEPTION 'control cluster required';
 END IF;
 REVOKE ALL ON DATABASE unstandard_control FROM PUBLIC;
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 FOREACH g IN ARRAY ARRAY['planner','approver','runner','observer','mail','gateway'] LOOP
   u:='synthetic_'||g;
   EXECUTE format('CREATE ROLE %I NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',u);
   EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE','v12_'||g,u);
   EXECUTE format('GRANT CONNECT ON DATABASE unstandard_control TO %I',u);
   EXECUTE format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L',u,'15s');
 END LOOP;
END $$;
COMMIT;
