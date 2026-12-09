import { Readable } from "node:stream";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Hono } from "hono";
import * as schema from "./db/schema.js";
import { readCsvHeaders } from "./empty-results.js";
import { openCsvObject } from "./storage.js";
import { parseReadinessConfig, suggestMapping, suggestRequirements } from "./readiness.js";

type Db = NodePgDatabase<typeof schema>;
async function headersFor(db: Db, campaignId: string) {
  // Imported raw rows retain every source header; avoid reloading a legacy CSV buffer on each poll.
  const [lead] = await db.select({ rawData: schema.leads.rawData }).from(schema.leads).where(eq(schema.leads.campaignId, campaignId)).limit(1);
  if (lead) return Object.keys(lead.rawData);
  const [source] = await db.select().from(schema.campaignImports).where(eq(schema.campaignImports.campaignId, campaignId)).limit(1);
  if (!source) return [];
  return readCsvHeaders(source.csvObjectKey ? await openCsvObject(source.csvObjectKey) : Readable.from(source.csvData ? [source.csvData] : []));
}
export function registerReadinessRoutes(app: Hono, db: Db) {
  app.get("/api/campaigns/:id/readiness", async (c) => {
    const id = c.req.param("id");
    const [campaign] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, id)).limit(1);
    if (!campaign) return c.json({ error: "Campaign not found." }, 404);
    const headers = await headersFor(db, id);
    const sampleRows = await db.select({ rawData: schema.leads.rawData }).from(schema.leads)
      .where(eq(schema.leads.campaignId, id)).orderBy(asc(schema.leads.sourceRow)).limit(3);
    const samples = Object.fromEntries(headers.map((header) => [header, sampleRows.map(({ rawData }) =>
      typeof rawData[header] === "string" ? String(rawData[header]).trim().slice(0, 160) : "",
    ).filter(Boolean)]));
    const [scoring] = await db.select({ id: schema.processingJobs.id }).from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, id),
      sql`(${schema.processingJobs.stage} in ('company_fit','title_fit','post_fit_checks') OR ${schema.processingJobs.counts} ? 'companyFit')`,
    )).limit(1);
    const [job] = await db.select().from(schema.processingJobs).where(eq(schema.processingJobs.campaignId, id)).orderBy(desc(schema.processingJobs.createdAt)).limit(1);
    return c.json({ headers, samples, config: campaign.readinessConfig ?? { mapping: suggestMapping(headers), ...suggestRequirements(campaign.icpText ?? "") },
      summary: campaign.readinessSummary, confirmed: Boolean(campaign.readinessConfig), locked: Boolean(scoring && campaign.readinessConfig) || Object.hasOwn(campaign.counts ?? {}, "qualified"),
      busy: Boolean(job && ["queued", "running", "paused"].includes(job.status)),
      importComplete: Boolean(job && !["import", "preprocessing", "prompt_generation"].includes(job.stage)),
    });
  });

  // A new scan processes existing raw records in bounded background batches, without resetting fit decisions.
  app.post("/api/campaigns/:id/readiness", async (c) => {
    const id = c.req.param("id");
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: "Provide valid JSON for readiness settings." }, 400); }
    const headers = await headersFor(db, id);
    let config;
    try { config = parseReadinessConfig(body, headers); } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid readiness settings." }, 400);
    }
    return db.transaction(async (tx) => {
      const [campaign] = await tx.select().from(schema.campaigns).where(eq(schema.campaigns.id, id)).for("update");
      if (!campaign) return c.json({ error: "Campaign not found." }, 404);
      const jobs = await tx.select().from(schema.processingJobs).where(eq(schema.processingJobs.campaignId, id)).orderBy(asc(schema.processingJobs.createdAt));
      if (jobs.some((job) => ["queued", "running", "paused"].includes(job.status))) return c.json({ error: "Finish or resume the active job before changing readiness settings." }, 409);
      if (Object.hasOwn(campaign.counts ?? {}, "qualified") || (campaign.readinessConfig && jobs.some((job) => ["company_fit", "title_fit", "post_fit_checks"].includes(job.stage) || Object.hasOwn(job.counts ?? {}, "companyFit")))) return c.json({ error: "Evidence settings are locked after scoring starts. Create a new campaign to use different criteria." }, 409);
      if (!jobs.some((job) => job.status === "completed" && Object.hasOwn(job.counts ?? {}, "imported"))) return c.json({ error: "Complete CSV preprocessing before reviewing company evidence." }, 409);
      const [pending] = await tx.select({ count: sql<number>`count(*)::int` }).from(schema.leads).where(and(eq(schema.leads.campaignId, id), eq(schema.leads.companyFit, "pending"), sql`${schema.leads.dropReason} is null`));
      await tx.update(schema.campaigns).set({ readinessConfig: config, readinessSummary: null, status: "queued", updatedAt: new Date() }).where(eq(schema.campaigns.id, id));
      const [job] = await tx.insert(schema.processingJobs).values({ campaignId: id, stage: "data_readiness", status: "queued", batchSize: 500,
        totalRows: Number(pending.count), counts: {},
      }).returning();
      return c.json({ job }, 202);
    });
  });
}
