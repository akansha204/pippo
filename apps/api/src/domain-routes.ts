import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Hono } from "hono";
import * as schema from "./db/schema.js";
import { isOutreachReady, verifyCompanyDomain, validatedCompanyDomain } from "./domain-verification.js";
import { isPersonalEmailProvider } from "./post-fit.js";

type Db = NodePgDatabase<typeof schema>;
export function registerDomainRoutes(app: Hono, db: Db) {
  // This only repairs email/domain evidence; company and title decisions are preserved.
  app.patch("/api/campaigns/:id/leads/:leadId/company-domain", async (c) => {
    const id = c.req.param("id"), leadId = c.req.param("leadId");
    if (![id, leadId].every((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))) return c.json({ error: "Invalid campaign or lead ID." }, 400);
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: "Provide a company website as JSON." }, 400); }
    const input = body as { companyDomain?: unknown; confirmedCompany?: unknown } | null;
    const domain = typeof input?.companyDomain === "string" && input.companyDomain.length <= 2048 ? validatedCompanyDomain(input.companyDomain) : null;
    if (!domain || input?.confirmedCompany !== true) return c.json({ error: "Provide a valid company website and confirm it belongs to this lead’s company." }, 400);
    return db.transaction(async (tx) => {
      const [campaign] = await tx.select().from(schema.campaigns).where(eq(schema.campaigns.id, id)).for("update");
      if (!campaign) return c.json({ error: "Campaign not found." }, 404);
      const [active] = await tx.select({ id: schema.processingJobs.id }).from(schema.processingJobs).where(and(
        eq(schema.processingJobs.campaignId, id), sql`${schema.processingJobs.status} in ('queued','running','paused')`,
      )).limit(1);
      if (active) return c.json({ error: "Finish the active campaign job before rechecking a domain." }, 409);
      const [lead] = await tx.select().from(schema.leads).where(and(eq(schema.leads.id, leadId), eq(schema.leads.campaignId, id))).for("update");
      if (!lead) return c.json({ error: "Lead not found." }, 404);
      if (!lead.postFitChecked || lead.companyFit !== "fit" || lead.titleFit !== "fit") return c.json({ error: "Complete both fit stages and final checks before correcting domain evidence." }, 409);
      if (lead.dropReason && !["domain_mismatch", "company_domain_unverified", "personal_email"].includes(lead.dropReason)) return c.json({ error: "This lead failed another data check." }, 409);
      const verification = verifyCompanyDomain(lead.email?.split("@").at(-1), domain);
      const emailDomain = lead.email?.split("@").at(-1)?.toLowerCase();
      const dropReason = emailDomain && isPersonalEmailProvider(emailDomain, domain) ? "personal_email" : verification.status === "mismatch" ? "domain_mismatch" : null;
      const rawData = { ...(lead.rawData ?? {}) };
      const domainHeaders = Object.keys(rawData).filter((header) => ["companydomain", "domain", "companywebsite", "website", "organizationwebsite"].includes(header.toLowerCase().replace(/[^a-z0-9]/g, "")));
      const mappedHeader = campaign.readinessConfig?.mapping.domain;
      if (mappedHeader && !domainHeaders.includes(mappedHeader)) domainHeaders.push(mappedHeader);
      for (const header of domainHeaders.length ? domainHeaders : ["company_domain"]) rawData[header] = domain;
      const [updated] = await tx.update(schema.leads).set({ companyDomain: domain, companyDomainSource: "user_provided",
        domainCheckStatus: verification.status, domainCheckReason: verification.reason, domainCheckedAt: new Date(), dropReason,
        rawData,
        companyEvidence: lead.companyEvidence ? { ...lead.companyEvidence, domain } : null,
      }).where(eq(schema.leads.id, leadId)).returning();
      const [totals] = await tx.select({
        qualified: sql<number>`count(*) filter (where company_fit='fit' and title_fit='fit' and post_fit_checked and domain_check_status='matched' and drop_reason is null)::int`,
        domainUnverified: sql<number>`count(*) filter (where company_fit='fit' and title_fit='fit' and post_fit_checked and domain_check_status='unverified' and drop_reason is null)::int`,
        domainMismatchDropped: sql<number>`count(*) filter (where drop_reason='domain_mismatch')::int`,
        personalEmailDropped: sql<number>`count(*) filter (where drop_reason='personal_email')::int`,
      }).from(schema.leads).where(eq(schema.leads.campaignId, id));
      await tx.update(schema.campaigns).set({ counts: { ...campaign.counts, ...totals }, updatedAt: new Date() }).where(eq(schema.campaigns.id, id));
      return c.json({ lead: updated, readyForOutreach: isOutreachReady(updated) });
    });
  });
}
