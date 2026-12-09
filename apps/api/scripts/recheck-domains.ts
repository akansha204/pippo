/** Dry run by default. Apply after the schema migration, with workers stopped. No model calls. */
import { config } from "dotenv";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/index.js";
import * as schema from "../src/db/schema.js";
import { verifyCompanyDomain, validatedCompanyDomain } from "../src/domain-verification.js";
import { isPersonalEmailProvider } from "../src/post-fit.js";

config({ path: "../../.env" });
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) throw new Error("A database connection is required.");
const { db, pool } = createDatabase(url);
const apply = process.argv.includes("--apply");
const totals = { checked: 0, matched: 0, mismatch: 0, unverified: 0, qualifiedBefore: 0, qualifiedAfter: 0 };
async function main() {
try {
  await db.transaction(async (tx) => {
    // Require a maintenance window; locks also serialize this script with corrections to a campaign.
    const campaigns = await tx.select({ id: schema.campaigns.id }).from(schema.campaigns).orderBy(schema.campaigns.id).for("update");
    const [active] = await tx.select({ id: schema.processingJobs.id }).from(schema.processingJobs)
      .where(sql`${schema.processingJobs.status} in ('queued','running','paused')`).limit(1);
    if (active) throw new Error("Finish all active jobs and stop workers before rechecking historical results.");
    for (const campaign of campaigns) {
      let cursor = 0;
      while (true) {
        const leads = await tx.select().from(schema.leads).where(and(eq(schema.leads.campaignId, campaign.id),
          eq(schema.leads.postFitChecked, true), gt(schema.leads.sourceRow, cursor)))
          .orderBy(asc(schema.leads.sourceRow)).limit(500);
        if (!leads.length) break;
        const changes = leads.map((lead) => {
          const emailDomain = lead.email?.split("@").at(-1);
          const result = verifyCompanyDomain(emailDomain, lead.companyDomain);
          let dropReason = lead.dropReason;
          if (!dropReason || ["domain_mismatch", "company_domain_unverified", "personal_email"].includes(dropReason)) {
            dropReason = emailDomain && isPersonalEmailProvider(emailDomain.toLowerCase(), validatedCompanyDomain(lead.companyDomain))
              ? "personal_email" : result.status === "mismatch" ? "domain_mismatch" : null;
          }
          totals.checked++; totals[result.status]++;
          if (lead.companyFit === "fit" && lead.titleFit === "fit") {
            if (lead.domainCheckStatus === "matched" && !lead.dropReason) totals.qualifiedBefore++;
            if (result.status === "matched" && !dropReason) totals.qualifiedAfter++;
          }
          return sql`(${lead.id}::uuid, ${result.status}::text, ${result.reason}::text, ${dropReason}::text)`;
        });
        if (apply) await tx.execute(sql`UPDATE leads AS lead SET domain_check_status = change.status,
          domain_check_reason = change.reason, drop_reason = change.drop_reason, domain_checked_at = now()
          FROM (VALUES ${sql.join(changes, sql`, `)}) AS change(id,status,reason,drop_reason) WHERE lead.id=change.id`);
        cursor = leads.at(-1)!.sourceRow;
      }
      if (apply) await tx.execute(sql`UPDATE campaigns SET counts = COALESCE(counts,'{}'::jsonb) || (
        SELECT jsonb_build_object(
          'qualified',count(*) filter (where company_fit='fit' and title_fit='fit' and post_fit_checked and domain_check_status='matched' and drop_reason is null),
          'domainUnverified',count(*) filter (where company_fit='fit' and title_fit='fit' and post_fit_checked and domain_check_status='unverified' and drop_reason is null),
          'domainMismatchDropped',count(*) filter (where drop_reason='domain_mismatch'),
          'personalEmailDropped',count(*) filter (where drop_reason='personal_email'))
        FROM leads WHERE campaign_id=${campaign.id}) WHERE id=${campaign.id} AND counts ? 'qualified'`);
    }
  });
  console.log(JSON.stringify({ mode: apply ? "applied" : "dry_run", ...totals }, null, 2));
} finally { await pool.end(); }

}
void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Domain recheck failed."); process.exitCode = 1; });
