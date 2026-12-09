ALTER TABLE "leads" ADD COLUMN "domain_check_reason" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "domain_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "company_domain_source" text DEFAULT 'uploaded_csv' NOT NULL;--> statement-breakpoint
-- Fail closed for historical checks: the old implementation accepted missing/invalid domains.
-- Fit decisions are preserved. Run scripts/recheck-domains.ts to validate existing evidence.
UPDATE leads SET domain_check_status = 'unverified',
  domain_check_reason = 'requires_reverification', domain_checked_at = NULL,
  drop_reason = CASE WHEN drop_reason = 'company_domain_unverified' THEN NULL ELSE drop_reason END
WHERE post_fit_checked = true;
--> statement-breakpoint
UPDATE campaigns AS campaign SET counts = COALESCE(campaign.counts, '{}'::jsonb) || jsonb_build_object(
  'qualified', 0,
  'domainUnverified', (SELECT count(*) FROM leads WHERE campaign_id = campaign.id
    AND company_fit = 'fit' AND title_fit = 'fit' AND post_fit_checked AND drop_reason IS NULL)
) WHERE campaign.counts ? 'qualified';
