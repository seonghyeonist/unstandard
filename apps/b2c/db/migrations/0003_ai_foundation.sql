CREATE TABLE "b2c"."ai_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"consent_version" text NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"request_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"output" jsonb,
	"finished_at" timestamp with time zone,
	CONSTRAINT "ai_reports_order_revision" UNIQUE("order_id","revision"),
	CONSTRAINT "ai_reports_consent" CHECK ("b2c"."ai_reports"."consent_version" = 'ai-v1' and "b2c"."ai_reports"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "b2c"."ai_reservations" (
	"job_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"period" text NOT NULL,
	"cap_cents" integer NOT NULL,
	CONSTRAINT "ai_reservations_attempt" UNIQUE("job_id","attempt"),
	CONSTRAINT "ai_reservations_limits" CHECK ("b2c"."ai_reservations"."attempt" between 1 and 3 and "b2c"."ai_reservations"."cap_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "b2c"."ai_reports" ADD CONSTRAINT "ai_reports_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "b2c"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "b2c"."ai_reports" ADD CONSTRAINT "ai_reports_member_scope" FOREIGN KEY ("room_id","member_id") REFERENCES "b2c"."members"("room_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_reservations_period" ON "b2c"."ai_reservations" USING btree ("period");