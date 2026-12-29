-- Install only in a dedicated, disposable integration DB. No automatic migration,
-- no allowance by default. A trusted operator provisions one finite pilot budget.
CREATE TABLE b2c.didit_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  remaining_cents integer NOT NULL CHECK(remaining_cents >= 0),
  deadline timestamptz NOT NULL
);
CREATE TABLE b2c.didit_attempt (
  operation uuid PRIMARY KEY,
  scope text NOT NULL,
  actor text NOT NULL CHECK(actor ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK(purpose IN ('buyer','partner')),
  binding text UNIQUE NOT NULL CHECK(binding ~ '^[0-9a-f]{64}$'),
  session_id uuid UNIQUE,
  pending_event uuid,
  last_event_created_at bigint CHECK(last_event_created_at >= 0),
  last_event_status text,
  state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','waiting','approved','denied','used')),
  expires timestamptz NOT NULL
);
CREATE TABLE b2c.didit_event (
  event_id uuid PRIMARY KEY,
  operation uuid NOT NULL REFERENCES b2c.didit_attempt ON DELETE CASCADE
);
