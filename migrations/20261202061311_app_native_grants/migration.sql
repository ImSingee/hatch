CREATE TABLE "app_native_grants" (
	"app_id" text,
	"capability" text,
	"params" jsonb DEFAULT '{}' NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"granted_by" text NOT NULL,
	CONSTRAINT "app_native_grants_pkey" PRIMARY KEY("app_id","capability")
);
--> statement-breakpoint
ALTER TABLE "app_native_grants" ADD CONSTRAINT "app_native_grants_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;