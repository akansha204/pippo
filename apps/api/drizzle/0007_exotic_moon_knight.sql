ALTER TYPE "public"."processing_stage" ADD VALUE 'data_readiness' BEFORE 'company_fit';--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "readiness_config" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "readiness_summary" jsonb;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "company_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "readiness_status" text DEFAULT 'unreviewed' NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "missing_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "domain_check_status" text DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
CREATE INDEX "leads_campaign_readiness_idx" ON "leads" USING btree ("campaign_id","readiness_status","source_row");
