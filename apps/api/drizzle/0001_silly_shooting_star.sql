CREATE TABLE "campaign_imports" (
	"campaign_id" uuid PRIMARY KEY NOT NULL,
	"csv_file_name" text NOT NULL,
	"csv_data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "leads_campaign_row_idx";--> statement-breakpoint
ALTER TABLE "campaign_imports" ADD CONSTRAINT "campaign_imports_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leads_campaign_row_idx" ON "leads" USING btree ("campaign_id","source_row");