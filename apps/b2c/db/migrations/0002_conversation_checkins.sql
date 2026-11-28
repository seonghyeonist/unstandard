CREATE TABLE "b2c"."checkins" (
	"room_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"response" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "checkins_round_member_revision" UNIQUE("round_id","member_id","revision"),
	CONSTRAINT "checkins_response" CHECK ("b2c"."checkins"."response" in ('kept', 'adjust', 'skip'))
);
--> statement-breakpoint
ALTER TABLE "b2c"."rooms" ADD COLUMN "pair_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "b2c"."checkins" ADD CONSTRAINT "checkins_round_scope" FOREIGN KEY ("room_id","round_id") REFERENCES "b2c"."rounds"("room_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "b2c"."checkins" ADD CONSTRAINT "checkins_member_scope" FOREIGN KEY ("room_id","member_id") REFERENCES "b2c"."members"("room_id","id") ON DELETE cascade ON UPDATE no action;