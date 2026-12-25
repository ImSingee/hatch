CREATE TABLE "apns_credentials" (
	"id" text PRIMARY KEY,
	"topic" text NOT NULL,
	"team_id" text NOT NULL,
	"key_id" text NOT NULL,
	"private_key_ciphertext" text NOT NULL,
	"production" boolean NOT NULL,
	"sandbox" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apns_credentials_environment_check" CHECK ("apns_credentials"."production" or "apns_credentials"."sandbox")
);
--> statement-breakpoint
ALTER TABLE "notification_destinations" ADD COLUMN "apns_topic" text;--> statement-breakpoint
CREATE UNIQUE INDEX "apns_credentials_production_idx" ON "apns_credentials" ("topic") WHERE "apns_credentials"."production";--> statement-breakpoint
CREATE UNIQUE INDEX "apns_credentials_sandbox_idx" ON "apns_credentials" ("topic") WHERE "apns_credentials"."sandbox";