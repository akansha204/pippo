# Company domain verification

Domain comparison records `matched`, `mismatch`, or `unverified`. An unchecked lead is distinguished by `post_fit_checked=false` and a null `domain_checked_at`.

- Missing company domains: `unverified / missing_company_domain`.
- Invalid company websites: `unverified / invalid_company_domain`.
- Missing or invalid email domains: `unverified / invalid_email_domain`.
- Different company/email brands: `mismatch / different_company_domain`.
- A match follows the assignment's same-brand/different-TLD rules. It is not DNS ownership verification or a deliverability check.

Company and title fit decisions remain independent. Final checks hold unverifiable leads for review with no drop reason. Standard qualified JSON and CSV endpoints require both fit decisions, completed post-fit checks, `domain_check_status='matched'`, and no drop reason. Personal mailbox exclusions still apply, with the same-company-provider exception.

## Reviewing a domain

In Prospect review, choose **Domains needing review**. Open **Add website and recheck**, enter an independently verified company website, and confirm it belongs to the displayed company. The PATCH endpoint is `/api/campaigns/:id/leads/:leadId/company-domain` with `{companyDomain, confirmedCompany: true}`. It records `company_domain_source='user_provided'`, the result and timestamp; it does not infer the website from the contact's email. The API refuses corrections while a job is active or before both fit stages and final checks finish. Repeated corrections recompute counts instead of incrementing them.

## Rolling out existing records

Use a maintenance window with workers stopped. Apply the checked-in Drizzle migrations through the usual migration command using the direct database URL. Migration `0008_tranquil_leo` invalidates historical domain verification (the old checker could accept missing evidence), preserves fit decisions, and sets completed campaigns' qualified counts to zero until revalidated. Deploy the matching API and web code together.

From `apps/api`, run:

```sh
pnpm exec tsx scripts/recheck-domains.ts
```

The default is a dry run. It prints only aggregate before/projected-after counts and does not change lead records. Review these numbers, then apply:

```sh
pnpm exec tsx scripts/recheck-domains.ts --apply
```

The script uses bounded reads, a transaction, campaign locks, and refuses active or paused jobs. It performs no LLM calls, preserves unrelated rejection reasons, and recalculates campaign qualification counts. Its `qualifiedBefore` is the state at script execution, after schema migration invalidation. Keep the pre-migration qualified counts separately if comparing the legacy result to the new result.

Restart workers after the recheck completes. Records without usable company evidence remain held for review. This repository change does not apply migrations or rechecks to any live environment automatically.

## Verification

Focused unit and route tests cover missing/invalid domains, URL normalization, permitted domain variations, personal-email exceptions, API input validation, active-job exclusion, corrected lead eligibility, and repeated-safe count recomputation. The migration, dry run, apply, actual worker, qualified JSON/CSV exports and manual correction were also exercised against a disposable PostgreSQL 16 database with synthetic fixtures.
