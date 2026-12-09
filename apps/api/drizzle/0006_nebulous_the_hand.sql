ALTER TABLE "campaign_imports" ALTER COLUMN "csv_data" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_imports" ADD COLUMN "csv_object_key" text;