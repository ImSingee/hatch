ALTER TABLE "apps" ADD COLUMN "test_source_app_id" text;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "test_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "apps_test_source_idx" ON "apps" ("test_source_app_id");--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_test_source_app_id_apps_id_fkey" FOREIGN KEY ("test_source_app_id") REFERENCES "apps"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_test_check" CHECK (("test_source_app_id" is null) = ("test_expires_at" is null));