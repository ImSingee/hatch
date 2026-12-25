ALTER TABLE "apps" ADD COLUMN "shortcut_token" text;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "shortcut_icon" text;--> statement-breakpoint
CREATE UNIQUE INDEX "apps_shortcut_token_idx" ON "apps" ("shortcut_token");