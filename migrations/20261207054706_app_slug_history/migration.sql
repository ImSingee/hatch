CREATE TABLE "app_slug_history" (
	"slug" text PRIMARY KEY,
	"app_id" text NOT NULL,
	"renamed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "app_slug_history_app_idx" ON "app_slug_history" ("app_id");--> statement-breakpoint
ALTER TABLE "app_slug_history" ADD CONSTRAINT "app_slug_history_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;