CREATE TABLE "user_app_themes" (
	"user_id" text,
	"app_id" text,
	"theme_preset" text,
	"custom_theme_id" text,
	"accent" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_app_themes_pkey" PRIMARY KEY("user_id","app_id")
);
--> statement-breakpoint
ALTER TABLE "user_app_themes" ADD CONSTRAINT "user_app_themes_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_app_themes" ADD CONSTRAINT "user_app_themes_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_app_themes" ADD CONSTRAINT "user_app_themes_custom_theme_id_themes_id_fkey" FOREIGN KEY ("custom_theme_id") REFERENCES "themes"("id") ON DELETE SET NULL;