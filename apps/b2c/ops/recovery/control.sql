-- Once, on an independent synthetic control cluster only. No application migrations.
BEGIN;
DO $$ BEGIN
 IF current_database() <> 'unstandard_control' THEN RAISE EXCEPTION 'wrong control database'; END IF;
END $$;
CREATE ROLE v12_planner NOLOGIN;
CREATE ROLE v12_approver NOLOGIN;
CREATE ROLE v12_runner NOLOGIN;
CREATE ROLE v12_observer NOLOGIN;
CREATE ROLE v12_mail NOLOGIN;
CREATE ROLE v12_gateway NOLOGIN;
CREATE SCHEMA control;
REVOKE ALL ON SCHEMA control FROM public;
GRANT USAGE ON SCHEMA control TO v12_planner,v12_approver,v12_runner,v12_observer,v12_mail,v12_gateway;
SET LOCAL search_path = control, pg_catalog;
CREATE DOMAIN digest AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');
CREATE TABLE jobs (
 run uuid PRIMARY KEY, scope digest UNIQUE NOT NULL,
 kind text NOT NULL CHECK (kind IN ('neon','service','postgres')),
 owner_id text NOT NULL, lineage uuid NOT NULL, parent_ref text NOT NULL,
 CHECK ((kind='neon' AND parent_ref ~ '^[a-z0-9-]{1,80}$') OR
        (kind<>'neon' AND parent_ref ~ '^evm-[a-z0-9]{8,50}$')),
 reserved_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 state text NOT NULL DEFAULT 'RESERVED' CHECK(state IN ('RESERVED','ARMED','CREATED','RETIRING','VERIFIED')),
 target text, created_at timestamptz, armed_proof digest, next_try timestamptz,
 fence bigint NOT NULL DEFAULT 0, lease_until timestamptz, retirement_requested_at timestamptz, mail_drain_until timestamptz, provider_seen_at timestamptz, observed digest, final_proof digest,
 UNIQUE(kind,owner_id,target),
 CHECK ((kind='neon' AND owner_id ~ '^org-[a-z0-9-]{1,56}$') OR
        (kind<>'neon' AND owner_id ~ '^tea-[a-z0-9]{8,50}$' AND encode(sha256(convert_to(owner_id,'UTF8')),'hex') <> 'b2516bae86f34b64b6181e62495bc8311b01506a4e06ad46a90d0dd1abf48516')),
 CHECK ((target IS NULL)=(created_at IS NULL))
);
CREATE TABLE history (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run uuid REFERENCES jobs,
 at_time timestamptz NOT NULL DEFAULT clock_timestamp(), event text NOT NULL, fence bigint, proof digest
);
CREATE TABLE attempts(run uuid PRIMARY KEY REFERENCES jobs, scope digest UNIQUE NOT NULL,
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE FUNCTION reserve(r uuid,s digest,k text,o text,l uuid,p text) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 INSERT INTO jobs(run,scope,kind,owner_id,lineage,parent_ref) VALUES(r,s,k,o,l,p);
 INSERT INTO history(run,event) VALUES(r,'RESERVED');
END $$;
CREATE FUNCTION arm(r uuid,s digest,proof digest) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 UPDATE jobs SET state='ARMED',armed_proof=proof,next_try=reserved_at+interval '20 hours'
 WHERE run=r AND scope=s AND state='RESERVED' AND kind IN ('service','postgres') AND proof IS NOT NULL
 AND clock_timestamp()<reserved_at+interval '5 minutes';
 IF NOT FOUND THEN RAISE EXCEPTION 'not armable'; END IF;
 INSERT INTO history(run,event,proof) VALUES(r,'ARMED',proof);
END $$;
CREATE FUNCTION bind_target(r uuid,s digest,l uuid,id text,t timestamptz,f bigint) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 UPDATE jobs SET target=id,created_at=t,state=CASE WHEN state='ARMED' THEN 'CREATED' ELSE state END
 WHERE run=r AND scope=s AND lineage=l AND target IS NULL AND id ~ '^[a-z0-9-]{1,64}$'
 AND t>=reserved_at AND t<reserved_at+interval '5 minutes' AND t<=clock_timestamp()
 AND ((state='ARMED' AND f=0 AND pg_has_role(session_user,'v12_planner','member')) OR
 (state='RETIRING' AND fence=f AND lease_until>clock_timestamp() AND pg_has_role(session_user,'v12_runner','member')));
 IF NOT FOUND THEN RAISE EXCEPTION 'binding rejected'; END IF;
 INSERT INTO history(run,event,fence) VALUES(r,'CREATED',f);
END $$;
-- Creator can give up the resource early, including an uncertain create.
-- The independent runner still owns deletion and verifies its exact target.
CREATE FUNCTION request_retirement(r uuid,s digest) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
DECLARE n timestamptz;
BEGIN
 -- Serialize against take_mail before inspecting an in-flight reservation.
 -- Ten minutes cover the eight-minute receipt reader plus HTTP and card checks.
 -- No grace period can override the original 20-hour deadline.
 PERFORM 1 FROM jobs WHERE run=r AND scope=s FOR UPDATE;
 n:=clock_timestamp();
 UPDATE jobs SET retirement_requested_at=n,
 next_try=least(next_try,greatest(n,mail_drain_until,reserved_at+interval '5 minutes 1 second'))
 WHERE run=r AND scope=s AND state IN ('ARMED','CREATED') AND retirement_requested_at IS NULL;
 IF FOUND THEN
   INSERT INTO history(run,event) VALUES(r,'RETIREMENT_REQUESTED');
 ELSIF NOT EXISTS(SELECT 1 FROM jobs WHERE run=r AND scope=s AND retirement_requested_at IS NOT NULL) THEN
   RAISE EXCEPTION 'not eligible for early retirement';
 END IF;
END $$;
CREATE FUNCTION take_mail(r uuid,s digest) RETURNS boolean LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
DECLARE claimed timestamptz;
BEGIN
 PERFORM 1 FROM jobs WHERE run=r AND scope=s AND state='CREATED' AND kind='service'
 AND retirement_requested_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 claimed:=clock_timestamp();
 IF NOT EXISTS (SELECT 1 FROM jobs WHERE run=r
   AND claimed+interval '10 minutes'<next_try) THEN RETURN false; END IF;
 INSERT INTO attempts(run,scope,claimed_at) VALUES(r,s,claimed) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 -- Updating the same row forces stale REPEATABLE READ planners to retry.
 UPDATE jobs SET mail_drain_until=claimed+interval '10 minutes' WHERE run=r;
 RETURN true;
END $$;
CREATE FUNCTION claim(r uuid) RETURNS SETOF jobs LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
DECLARE j jobs; n timestamptz; final_at timestamptz;
BEGIN
 SELECT * INTO j FROM jobs WHERE run=r FOR UPDATE;
 n:=clock_timestamp();
 IF NOT FOUND OR j.state NOT IN ('ARMED','CREATED','RETIRING') THEN RETURN; END IF;
 IF n>=j.reserved_at+interval '24 hours' AND NOT EXISTS
 (SELECT 1 FROM history WHERE run=r AND event='BREACH') THEN
   INSERT INTO history(run,event,fence) VALUES(r,'BREACH',j.fence);
 END IF;
 IF j.next_try>n OR j.lease_until>n THEN RETURN; END IF;
 -- Early retries must not push the normal 20h or emergency 23h30 sweep back.
 final_at:=j.reserved_at+CASE WHEN n<j.reserved_at+interval '20 hours'
   THEN interval '20 hours' ELSE interval '1410 minutes' END;
 UPDATE jobs SET state='RETIRING', fence=fence+1, lease_until=least(n+interval '4 minutes',CASE WHEN n<final_at THEN final_at END),
 next_try=least(n+interval '15 minutes',CASE WHEN n<final_at THEN final_at END)
 WHERE run=r RETURNING * INTO j;
 INSERT INTO history(run,event,fence) VALUES(r,'RETIRING',j.fence);
 RETURN NEXT j;
END $$;
CREATE FUNCTION held(r uuid,f bigint,id text) RETURNS boolean LANGUAGE sql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM jobs WHERE run=r AND state='RETIRING' AND fence=f
 AND lease_until>clock_timestamp() AND target=id)
$$;
-- A planner-supplied ID cannot by itself turn two 404s into verified disposal.
-- Persist the runner's list+detail check before DELETE so a lost reply is recoverable.
CREATE FUNCTION sight(r uuid,f bigint,id text) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 UPDATE jobs SET provider_seen_at=clock_timestamp()
 WHERE run=r AND state='RETIRING' AND fence=f AND target=id
 AND kind IN ('service','postgres') AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'stale sighting'; END IF;
 INSERT INTO history(run,event,fence) VALUES(r,'PROVIDER_SEEN',f);
END $$;
CREATE FUNCTION finish_round(r uuid,f bigint,e control.digest) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 UPDATE jobs SET lease_until=NULL,observed=e
 WHERE run=r AND state='RETIRING' AND fence=f AND lease_until>clock_timestamp()
 AND (e IS NULL OR (target IS NOT NULL AND provider_seen_at IS NOT NULL));
 IF NOT FOUND THEN RAISE EXCEPTION 'stale lease'; END IF;
 INSERT INTO history(run,event,fence,proof) VALUES(r,CASE WHEN e IS NULL THEN 'RETRY' ELSE 'OBSERVED' END,f,e);
END $$;
-- An independent observer must also reconcile keys, dependent resources and billing.
CREATE FUNCTION attest(r uuid,s digest,f bigint,e digest,keys_proof digest,billing digest,inventory digest)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,control,pg_temp AS $$
BEGIN
 UPDATE jobs SET state='VERIFIED',final_proof=inventory,next_try=NULL
 WHERE run=r AND state='RETIRING' AND scope=s AND observed=e AND lease_until IS NULL AND fence=f
 AND inventory IS NOT NULL AND keys_proof IS NOT NULL AND billing IS NOT NULL
 AND EXISTS(SELECT 1 FROM history WHERE run=r AND event='OBSERVED' AND fence=f AND proof=e);
 IF NOT FOUND THEN RAISE EXCEPTION 'missing proof or stale round'; END IF;
 -- A delayed observer can finalize between ticks. Record the breach even then.
 INSERT INTO history(run,event,fence)
 SELECT r,'BREACH',f FROM jobs WHERE run=r AND clock_timestamp()>=reserved_at+interval '24 hours'
 AND NOT EXISTS (SELECT 1 FROM history WHERE run=r AND event='BREACH');
 INSERT INTO history(run,event,fence,proof) VALUES(r,'KEYS',f,keys_proof),(r,'BILLING',f,billing),(r,'VERIFIED',f,inventory);
END $$;
-- Dedicated authority. Immutable used operation IDs, signed receipts and deletion tags.
CREATE TABLE journal(lineage uuid, key text, value jsonb NOT NULL, PRIMARY KEY(lineage,key));
CREATE TABLE locks(lineage uuid PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE deletions(lineage uuid,tag text, generation bigint NOT NULL, PRIMARY KEY(lineage,tag));
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA control FROM public;
REVOKE ALL ON ALL TABLES IN SCHEMA control FROM public;
GRANT EXECUTE ON FUNCTION reserve,request_retirement TO v12_planner;
GRANT EXECUTE ON FUNCTION arm TO v12_approver;
GRANT EXECUTE ON FUNCTION bind_target TO v12_planner,v12_runner;
GRANT EXECUTE ON FUNCTION claim,held,sight,finish_round TO v12_runner;
GRANT EXECUTE ON FUNCTION attest TO v12_observer;
GRANT EXECUTE ON FUNCTION take_mail TO v12_mail;
GRANT SELECT ON jobs,history TO v12_runner,v12_planner,v12_observer,v12_approver;
GRANT SELECT,INSERT ON journal,deletions TO v12_gateway;
GRANT SELECT,INSERT,UPDATE,DELETE ON locks TO v12_gateway;
COMMIT;
