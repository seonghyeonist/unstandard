CREATE TABLE "b2c"."funnel_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event" text NOT NULL,
	"mode" text NOT NULL,
	"dedupe_key" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "funnel_event_dedupe" UNIQUE("dedupe_key"),
	CONSTRAINT "funnel_event_name" CHECK ("b2c"."funnel_events"."event" in ('landing','sample_view','checkout_open','solo_view','invite_claim','pair_submit','agreement','checkin')),
	CONSTRAINT "funnel_event_mode" CHECK ("b2c"."funnel_events"."mode" in ('synthetic','sandbox')),
	CONSTRAINT "funnel_event_key" CHECK ("b2c"."funnel_events"."dedupe_key" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE INDEX "funnel_event_cohort" ON "b2c"."funnel_events" USING btree ("mode","recorded_at","event");