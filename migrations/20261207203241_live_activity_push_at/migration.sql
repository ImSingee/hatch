ALTER TABLE "app_live_activities" ADD COLUMN "push_at" timestamp(3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Until now `updated_at` was the push timestamp: the next push must follow it.
UPDATE "app_live_activities" SET "push_at" = "updated_at";--> statement-breakpoint
-- The stepped times may be ahead of the clock: no later than now, and never
-- before the start. An ended activity was last changed when it ended.
UPDATE "app_live_activities" SET
  "ended_at" = greatest("started_at", least("ended_at", now())),
  "updated_at" = greatest("started_at", least("ended_at", now()))
WHERE "state" = 'ended';--> statement-breakpoint
UPDATE "app_live_activities" SET "updated_at" = greatest("started_at", least("updated_at", now())) WHERE "state" = 'active';
