ALTER TABLE "b2c"."orders" DROP CONSTRAINT "orders_payment_mode",
  ADD CONSTRAINT "orders_payment_mode" CHECK ("payment_mode" IN ('synthetic','sandbox','live'));
--> statement-breakpoint
ALTER TABLE "b2c"."funnel_events" DROP CONSTRAINT "funnel_event_mode",
  ADD CONSTRAINT "funnel_event_mode" CHECK ("mode" IN ('synthetic','sandbox','live'));
