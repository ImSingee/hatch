CREATE TABLE "app_glance_widgets" (
	"app_id" text,
	"widget_id" text,
	"document" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_glance_widgets_pkey" PRIMARY KEY("app_id","widget_id")
);
--> statement-breakpoint
CREATE TABLE "app_live_activities" (
	"id" text PRIMARY KEY,
	"app_id" text NOT NULL,
	"key" text,
	"state" text DEFAULT 'active' NOT NULL,
	"document" jsonb NOT NULL,
	"stale_at" timestamp with time zone,
	"relevance" double precision,
	"dismiss_at" timestamp with time zone,
	"started_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp(3) with time zone,
	CONSTRAINT "app_live_activities_state_check" CHECK ((
        ("app_live_activities"."state" = 'active'
          and "app_live_activities"."ended_at" is null)
        or ("app_live_activities"."state" = 'ended'
          and "app_live_activities"."ended_at" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "app_live_activity_tokens" (
	"activity_id" text,
	"destination_id" text,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_live_activity_tokens_pkey" PRIMARY KEY("activity_id","destination_id")
);
--> statement-breakpoint
CREATE TABLE "notification_glance_tokens" (
	"destination_id" text PRIMARY KEY,
	"push_to_start_token" text,
	"widget_push_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "app_live_activities_key_idx" ON "app_live_activities" ("app_id","key") WHERE "app_live_activities"."state" = 'active' and "app_live_activities"."key" is not null;--> statement-breakpoint
CREATE INDEX "app_live_activities_app_idx" ON "app_live_activities" ("app_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "app_live_activity_tokens_token_idx" ON "app_live_activity_tokens" ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_glance_tokens_push_to_start_idx" ON "notification_glance_tokens" ("push_to_start_token") WHERE "notification_glance_tokens"."push_to_start_token" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_glance_tokens_widget_push_idx" ON "notification_glance_tokens" ("widget_push_token") WHERE "notification_glance_tokens"."widget_push_token" is not null;--> statement-breakpoint
ALTER TABLE "app_glance_widgets" ADD CONSTRAINT "app_glance_widgets_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "app_live_activities" ADD CONSTRAINT "app_live_activities_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "app_live_activity_tokens" ADD CONSTRAINT "app_live_activity_tokens_4NQkEjF5koSY_fkey" FOREIGN KEY ("activity_id") REFERENCES "app_live_activities"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "app_live_activity_tokens" ADD CONSTRAINT "app_live_activity_tokens_ZXco74dI1fIU_fkey" FOREIGN KEY ("destination_id") REFERENCES "notification_destinations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_glance_tokens" ADD CONSTRAINT "notification_glance_tokens_w2UuylI62B9C_fkey" FOREIGN KEY ("destination_id") REFERENCES "notification_destinations"("id") ON DELETE CASCADE;