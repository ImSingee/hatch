ALTER TABLE "app_live_activities" ADD COLUMN "push_at" timestamp(3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Until now `updated_at` was the push timestamp: the next push must follow it.
UPDATE "app_live_activities" SET "push_at" = "updated_at";
