CREATE TYPE "public"."campaign_status" AS ENUM('draft', 'queued', 'processing', 'paused', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."fit_status" AS ENUM('pending', 'fit', 'no_fit', 'dropped');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'paused', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."processing_stage" AS ENUM('import', 'preprocessing', 'company_fit', 'title_fit', 'post_fit_checks', 'completed');--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" "campaign_status" DEFAULT 'draft' NOT NULL,
	"icp_file_name" text,
	"icp_text" text,
	"company_fit_prompt" text,
	"title_fit_prompt" text,
	"total_leads" integer DEFAULT 0 NOT NULL,
	"counts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"row_number" integer,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"source_row" integer NOT NULL,
	"raw_data" jsonb NOT NULL,
	"first_name" text,
	"last_name" text,
	"full_name" text,
	"email" text,
	"title" text,
	"company" text,
	"company_domain" text,
	"company_fit" "fit_status" DEFAULT 'pending' NOT NULL,
	"title_fit" "fit_status" DEFAULT 'pending' NOT NULL,
	"drop_reason" text,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"stage" "processing_stage" DEFAULT 'import' NOT NULL,
	"batch_size" integer DEFAULT 100 NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"last_completed_row" integer DEFAULT 0 NOT NULL,
	"counts" jsonb,
	"error_message" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_errors_campaign_idx" ON "import_errors" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "leads_campaign_row_idx" ON "leads" USING btree ("campaign_id","source_row");--> statement-breakpoint
CREATE INDEX "leads_campaign_email_idx" ON "leads" USING btree ("campaign_id","email");--> statement-breakpoint
CREATE INDEX "leads_campaign_fit_idx" ON "leads" USING btree ("campaign_id","company_fit","title_fit");--> statement-breakpoint
CREATE INDEX "processing_jobs_campaign_status_idx" ON "processing_jobs" USING btree ("campaign_id","status");