import { serve } from "@hono/node-server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { config } from "dotenv";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { PDFParse } from "pdf-parse";
import { Parser } from "csv-parse";
import { createDatabase } from "./db/index.js";
import * as schema from "./db/schema.js";
import { ImportWorker } from "./worker.js";
import { generateQualificationPrompts } from "./prompts.js";
import { registerReadinessRoutes } from "./readiness-routes.js";
import { registerDomainRoutes } from "./domain-routes.js";
import { readCsvHeaders } from "./empty-results.js";
import { createCsvUploadUrl, deleteCsvObject, getCsvObjectSize, isCsvObjectKey, openCsvObject, promoteCsvObject } from "./storage.js";

function countCsvRows(buffer: Buffer) {
  let lineBreaks = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index];
    if (byte === 10 || (byte === 13 && buffer[index + 1] !== 10)) lineBreaks += 1;
  }
  return Math.max(0, lineBreaks - (buffer.length && buffer.at(-1) !== 10 && buffer.at(-1) !== 13 ? 0 : 1));
}

async function countCsvRecords(stream: Readable) {
  const parser = stream.pipe(new Parser({ bom: true, skip_empty_lines: true, skip_records_with_error: true }));
  let records = 0;
  try {
    for await (const _record of parser) records += 1;
  } finally {
    parser.destroy();
    stream.destroy();
  }
  if (records < 2) throw new Error("The CSV needs a header row and at least one lead row.");
  return records - 1;
}

config({ path: "../../.env" });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required to start the Pippo API");
}

const { db, pool } = createDatabase(databaseUrl);
const app = new Hono();
const worker = new ImportWorker(db);

app.use("/api/*", cors({
  origin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
  allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization"],
}));
app.use("/api/campaigns", bodyLimit({ maxSize: 32 * 1024 * 1024 }));

app.get("/health", (c) => c.json({ status: "ok", service: "pippo-api" }));
app.get("/health/database", async (c) => {
  try {
    await db.execute(sql`select 1`);
    return c.json({ status: "ok", service: "pippo-api", database: "ok" });
  } catch {
    return c.json(
      { status: "error", service: "pippo-api", database: "unavailable" },
      503,
    );
  }
});

app.post("/api/uploads/csv", async (c) => {
  const body = await c.req.json<{ fileName?: unknown; fileSize?: unknown }>();
  const fileName = typeof body.fileName === "string" ? body.fileName : "";
  const fileSize = Number(body.fileSize);
  if (!fileName.toLowerCase().endsWith(".csv")) return c.json({ error: "Lead list must be a .csv file." }, 400);
  if (!Number.isInteger(fileSize) || fileSize < 1 || fileSize > 25 * 1024 * 1024) {
    return c.json({ error: "CSV must be between 1 byte and 25 MB." }, 413);
  }
  try {
    return c.json(await createCsvUploadUrl(fileSize), 201);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not prepare CSV upload." }, 503);
  }
});

app.delete("/api/uploads/csv", async (c) => {
  const body = await c.req.json<{ objectKey?: unknown }>();
  const objectKey = typeof body.objectKey === "string" ? body.objectKey : "";
  if (!isCsvObjectKey(objectKey)) return c.json({ error: "CSV upload key is invalid." }, 400);
  try {
    await deleteCsvObject(objectKey);
    return c.body(null, 204);
  } catch {
    return c.json({ error: "Could not remove the incomplete CSV upload." }, 503);
  }
});

registerReadinessRoutes(app, db);
registerDomainRoutes(app, db);

app.get("/api/campaigns", async (c) => {
  const rows = await db.select().from(schema.campaigns).orderBy(desc(schema.campaigns.createdAt));
  const jobs = rows.length
    ? await db.select().from(schema.processingJobs).where(sql`${schema.processingJobs.campaignId} in (${sql.join(rows.map((row) => sql`${row.id}`), sql`, `)})`).orderBy(desc(schema.processingJobs.createdAt))
    : [];
  const latestJobs = new Map<string, (typeof jobs)[number]>();
  for (const job of jobs) if (!latestJobs.has(job.campaignId)) latestJobs.set(job.campaignId, job);
  return c.json({ campaigns: rows.map((campaign) => ({ ...campaign, job: latestJobs.get(campaign.id) ?? null })) });
});

app.post("/api/campaigns", async (c) => {
  const form = await c.req.formData();
  const name = String(form.get("name") ?? "").trim();
  const csv = form.get("csv");
  const csvKeyValue = form.get("csvKey");
  const csvObjectKey = typeof csvKeyValue === "string" ? csvKeyValue : "";
  const csvFileName = csvObjectKey ? String(form.get("csvFileName") ?? "") : csv instanceof File ? csv.name : "";
  const declaredCsvSize = Number(form.get("csvFileSize"));
  const icp = form.get("icp");
  if (!name || name.length > 120) return c.json({ error: "Campaign name is required (maximum 120 characters)." }, 400);
  if ((!(csv instanceof File) && !csvObjectKey) || !(icp instanceof File)) return c.json({ error: "Upload both a CSV lead list and an ICP PDF." }, 400);
  if (!csvFileName.toLowerCase().endsWith(".csv") || !icp.name.toLowerCase().endsWith(".pdf")) {
    return c.json({ error: "Lead list must be a .csv file and ICP must be a .pdf file." }, 400);
  }
  if (icp.size < 1 || icp.size > 5 * 1024 * 1024) {
    return c.json({ error: "CSV must be under 25 MB and ICP PDF under 5 MB." }, 413);
  }
  let csvData: Buffer | null = null;
  let csvTotalRows: number;
  if (csvObjectKey) {
    if (!isCsvObjectKey(csvObjectKey) || !Number.isInteger(declaredCsvSize) || declaredCsvSize < 1 || declaredCsvSize > 25 * 1024 * 1024) {
      return c.json({ error: "CSV upload details are invalid. Please upload the lead list again." }, 400);
    }
    try {
      const actualSize = await getCsvObjectSize(csvObjectKey);
      if (actualSize !== declaredCsvSize) return c.json({ error: "Uploaded CSV size did not match. Please try again." }, 400);
      csvTotalRows = await countCsvRecords(await openCsvObject(csvObjectKey));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Could not validate the uploaded CSV." }, 400);
    }
  } else {
    if (!(csv instanceof File) || csv.size < 1 || csv.size > 25 * 1024 * 1024) {
      return c.json({ error: "CSV must be under 25 MB and ICP PDF under 5 MB." }, 413);
    }
    csvData = Buffer.from(await csv.arrayBuffer());
    if (csvData.toString("utf8", 0, Math.min(csvData.length, 4096)).split(/[\r\n]+/).filter(Boolean).length < 2) {
      return c.json({ error: "The CSV needs a header row and at least one lead row." }, 400);
    }
    csvTotalRows = countCsvRows(csvData);
  }
  const pdfData = new Uint8Array(await icp.arrayBuffer());
  let icpText: string;
  const pdf = new PDFParse({ data: pdfData });
  try {
    const extracted = await pdf.getText();
    icpText = extracted.text.trim();
  } catch {
    return c.json({ error: "Could not read the ICP PDF. Please upload a valid, text-based PDF." }, 400);
  } finally {
    await pdf.destroy();
  }
  if (!icpText) return c.json({ error: "The ICP PDF does not contain readable text." }, 400);
  const newCampaignId = randomUUID();
  let storedCsvObjectKey: string | null = null;
  if (csvObjectKey) {
    try {
      storedCsvObjectKey = await promoteCsvObject(csvObjectKey, newCampaignId);
    } catch (error) {
      await deleteCsvObject(csvObjectKey).catch(() => undefined);
      return c.json({ error: error instanceof Error ? error.message : "Could not save the uploaded CSV." }, 503);
    }
  }
  let created: { campaign: typeof schema.campaigns.$inferSelect; job: typeof schema.processingJobs.$inferSelect };
  try {
    created = await db.transaction(async (tx) => {
      const [campaign] = await tx.insert(schema.campaigns).values({
        id: newCampaignId,
        name,
        status: "queued",
        icpFileName: icp.name,
        icpText,
        counts: {},
      }).returning();
      await tx.insert(schema.campaignImports).values({
        campaignId: campaign.id,
        csvFileName,
        csvData,
        csvObjectKey: storedCsvObjectKey,
      });
      const [job] = await tx.insert(schema.processingJobs).values({
        campaignId: campaign.id,
        status: "queued",
        stage: "import",
        batchSize: 500,
        totalRows: csvTotalRows,
        counts: {},
      }).returning();
      return { campaign, job };
    });
  } catch (error) {
    if (storedCsvObjectKey) await deleteCsvObject(storedCsvObjectKey).catch(() => undefined);
    if (csvObjectKey) await deleteCsvObject(csvObjectKey).catch(() => undefined);
    throw error;
  }
  if (csvObjectKey) await deleteCsvObject(csvObjectKey).catch(() => undefined);
  return c.json(created, 202);
});

app.get("/api/campaigns/:id", async (c) => {
  const [campaign] = await db.select().from(schema.campaigns)
    .where(eq(schema.campaigns.id, c.req.param("id"))).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  const [job] = await db.select().from(schema.processingJobs)
    .where(eq(schema.processingJobs.campaignId, campaign.id))
    .orderBy(desc(schema.processingJobs.createdAt)).limit(1);
  const errors = await db.select().from(schema.importErrors)
    .where(eq(schema.importErrors.campaignId, campaign.id))
    .orderBy(desc(schema.importErrors.createdAt)).limit(100);
  const [files] = await db.select({ csvFileName: schema.campaignImports.csvFileName })
    .from(schema.campaignImports).where(eq(schema.campaignImports.campaignId, campaign.id)).limit(1);
  return c.json({ campaign, job: job ?? null, importErrors: errors, files: { csvFileName: files?.csvFileName ?? null, icpFileName: campaign.icpFileName } });
});

app.get("/api/campaigns/:id/leads", async (c) => {
  const campaignId = c.req.param("id");
  const [campaign] = await db.select({ id: schema.campaigns.id })
    .from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  const requestedLimit = Number.parseInt(c.req.query("limit") ?? "25", 10);
  const requestedOffset = Number.parseInt(c.req.query("offset") ?? "0", 10);
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;
  const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
  const companyFit = c.req.query("companyFit");
  const titleFit = c.req.query("titleFit");
  const readiness = c.req.query("readiness");
  const domainReview = c.req.query("domainReview") === "true";
  const readyForOutreach = c.req.query("readyForOutreach") === "true";
  const where = and(
    eq(schema.leads.campaignId, campaignId),
    ...(domainReview ? [eq(schema.leads.postFitChecked, true), eq(schema.leads.domainCheckStatus, "unverified"), isNull(schema.leads.dropReason)] : []),
    ...(["ready", "needs_review", "unreviewed"].includes(readiness ?? "") ? [eq(schema.leads.readinessStatus, readiness as "ready" | "needs_review" | "unreviewed")] : []),
    ...(readyForOutreach ? [
      eq(schema.leads.companyFit, "fit" as const),
      eq(schema.leads.titleFit, "fit" as const),
      eq(schema.leads.postFitChecked, true),
      eq(schema.leads.domainCheckStatus, "matched"),
      isNull(schema.leads.dropReason),
    ] : []),
    ...(companyFit && ["fit", "no_fit", "pending", "dropped"].includes(companyFit) ? [eq(schema.leads.companyFit, companyFit as "fit" | "no_fit" | "pending" | "dropped")] : []),
    ...(titleFit && ["fit", "no_fit", "pending", "dropped"].includes(titleFit) ? [eq(schema.leads.titleFit, titleFit as "fit" | "no_fit" | "pending" | "dropped")] : []),
  );
  const [total] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.leads).where(where);
  const leads = await db.select({
    id: schema.leads.id,
    email: schema.leads.email,
    firstName: schema.leads.firstName,
    lastName: schema.leads.lastName,
    fullName: schema.leads.fullName,
    title: schema.leads.title,
    company: schema.leads.company,
    companyDomain: schema.leads.companyDomain,
    companyFit: schema.leads.companyFit,
    companyFitReason: schema.leads.companyFitReason,
    titleFit: schema.leads.titleFit,
    titleFitReason: schema.leads.titleFitReason,
    dropReason: schema.leads.dropReason,
    readinessStatus: schema.leads.readinessStatus,
    missingFields: schema.leads.missingFields,
    postFitChecked: schema.leads.postFitChecked,
    domainCheckStatus: schema.leads.domainCheckStatus,
    domainCheckReason: schema.leads.domainCheckReason,
    domainCheckedAt: schema.leads.domainCheckedAt,
    companyDomainSource: schema.leads.companyDomainSource,
  }).from(schema.leads).where(where).orderBy(schema.leads.sourceRow).limit(limit).offset(offset);
  return c.json({ leads, total: Number(total.count), limit, offset });
});

app.get("/api/campaigns/:id/files/csv", async (c) => {
  const [file] = await db.select({
    csvFileName: schema.campaignImports.csvFileName,
    csvData: schema.campaignImports.csvData,
    csvObjectKey: schema.campaignImports.csvObjectKey,
  })
    .from(schema.campaignImports).where(eq(schema.campaignImports.campaignId, c.req.param("id"))).limit(1);
  if (!file) return c.json({ error: "Campaign or source CSV not found." }, 404);
  const safeName = file.csvFileName.replace(/[\r\n"\\]/g, "_");
  const body = file.csvObjectKey
    ? Readable.toWeb(await openCsvObject(file.csvObjectKey))
    : file.csvData ? new Uint8Array(file.csvData) : null;
  if (!body) return c.json({ error: "Campaign or source CSV not found." }, 404);
  return c.body(body, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${safeName}"`,
    "Cache-Control": "no-store",
  });
});

app.patch("/api/campaigns/:id/prompts", async (c) => {
  const campaignId = c.req.param("id");
  const [job] = await db.select({ status: schema.processingJobs.status })
    .from(schema.processingJobs).where(eq(schema.processingJobs.campaignId, campaignId)).limit(1);
  if (!job) return c.json({ error: "Campaign not found." }, 404);
  if (job.status !== "completed") return c.json({ error: "Prompts are editable after preprocessing completes." }, 409);
  const body: unknown = await c.req.json();
  if (!body || typeof body !== "object") {
    return c.json({ error: "Provide both prompt strings." }, 400);
  }
  const prompts = body as Record<string, unknown>;
  if (typeof prompts.companyFitPrompt !== "string" || typeof prompts.titleFitPrompt !== "string") {
    return c.json({ error: "Provide both company-fit and title-fit prompts." }, 400);
  }
  const companyFitPrompt = prompts.companyFitPrompt.trim();
  const titleFitPrompt = prompts.titleFitPrompt.trim();
  if (!companyFitPrompt || !titleFitPrompt || companyFitPrompt.length > 20_000 || titleFitPrompt.length > 20_000) {
    return c.json({ error: "Each prompt must be between 1 and 20,000 characters." }, 400);
  }
  const [campaign] = await db.update(schema.campaigns).set({
    companyFitPrompt,
    titleFitPrompt,
    updatedAt: new Date(),
  }).where(eq(schema.campaigns.id, campaignId)).returning();
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  return c.json({ campaign });
});

app.post("/api/campaigns/:id/prompts/regenerate", async (c) => {
  const [campaign] = await db.select({ id: schema.campaigns.id, icpText: schema.campaigns.icpText })
    .from(schema.campaigns).where(eq(schema.campaigns.id, c.req.param("id"))).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  if (!campaign.icpText) return c.json({ error: "Campaign ICP text is missing." }, 409);
  const [job] = await db.select({ status: schema.processingJobs.status })
    .from(schema.processingJobs).where(eq(schema.processingJobs.campaignId, campaign.id)).limit(1);
  if (job?.status !== "completed") return c.json({ error: "Prompts can be regenerated after preprocessing completes." }, 409);
  const prompts = generateQualificationPrompts(campaign.icpText);
  const [updated] = await db.update(schema.campaigns).set({ ...prompts, updatedAt: new Date() })
    .where(eq(schema.campaigns.id, campaign.id)).returning();
  return c.json({ campaign: updated });
});

app.post("/api/campaigns/:id/company-fit", async (c) => {
  const expectedToken = process.env.COMPANY_FIT_ACTION_TOKEN;
  const providedToken = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expectedToken) return c.json({ error: "Company-fit action is not configured on the API." }, 503);
  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(providedToken);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return c.json({ error: "A valid company-fit action token is required." }, 401);
  }
  if (!process.env.LLM_API_KEY || !process.env.LLM_MODEL) {
    return c.json({ error: "Configure LLM_API_KEY and LLM_MODEL in the API environment to run company fit." }, 503);
  }
  const campaignId = c.req.param("id");
  return db.transaction(async (tx) => {
    const [campaign] = await tx.select({
      id: schema.campaigns.id,
      companyFitPrompt: schema.campaigns.companyFitPrompt,
      readinessConfig: schema.campaigns.readinessConfig,
      readinessSummary: schema.campaigns.readinessSummary,
    }).from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).for("update");
    if (!campaign) return c.json({ error: "Campaign not found." }, 404);
    if (!campaign.companyFitPrompt?.trim()) return c.json({ error: "Save a company-fit prompt before running company fit." }, 409);
    const [activeJob] = await tx.select({ id: schema.processingJobs.id })
      .from(schema.processingJobs).where(and(
        eq(schema.processingJobs.campaignId, campaignId),
        sql`${schema.processingJobs.status} in ('queued', 'running', 'paused')`,
      )).limit(1);
    if (activeJob) return c.json({ error: "A campaign job is already queued or running." }, 409);
    const [preprocessing] = await tx.select({ id: schema.processingJobs.id })
      .from(schema.processingJobs).where(and(
        eq(schema.processingJobs.campaignId, campaignId),
        eq(schema.processingJobs.stage, "completed"),
        eq(schema.processingJobs.status, "completed"),
      )).orderBy(desc(schema.processingJobs.createdAt)).limit(1);
    if (!preprocessing) return c.json({ error: "Company fit is available after CSV preprocessing completes." }, 409);
    if (!campaign.readinessConfig || !campaign.readinessSummary?.complete) return c.json({ error: "Confirm column mapping and finish the company evidence check before scoring." }, 409);
    const [pending] = await tx.select({ count: sql<number>`count(*)::int` }).from(schema.leads)
      .where(and(
        eq(schema.leads.campaignId, campaignId),
        eq(schema.leads.companyFit, "pending"),
        eq(schema.leads.readinessStatus, "ready"),
        sql`${schema.leads.dropReason} is null`,
      ));
    const totalRows = Number(pending.count);
    if (!totalRows) return c.json({ error: "No pending leads have the required company evidence. Review missing fields or adjust the confirmed mapping." }, 409);
    const [job] = await tx.insert(schema.processingJobs).values({
      campaignId,
      status: "queued",
      stage: "company_fit",
      batchSize: 10,
      totalRows,
      lastCompletedRow: 0,
      counts: {},
    }).returning();
    await tx.update(schema.campaigns).set({ status: "queued", updatedAt: new Date() })
      .where(eq(schema.campaigns.id, campaignId));
    return c.json({ job }, 202);
  });
});

app.post("/api/campaigns/:id/title-fit", async (c) => {
  const expectedToken = process.env.TITLE_FIT_ACTION_TOKEN ?? process.env.COMPANY_FIT_ACTION_TOKEN;
  const providedToken = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!expectedToken) return c.json({ error: "Title-fit action is not configured on the API." }, 503);
  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(providedToken);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return c.json({ error: "A valid title-fit action token is required." }, 401);
  }
  if (!process.env.LLM_API_KEY || !process.env.LLM_MODEL) {
    return c.json({ error: "Configure LLM_API_KEY and LLM_MODEL in the API environment to run title fit." }, 503);
  }
  const campaignId = c.req.param("id");
  const [campaign] = await db.select({
    id: schema.campaigns.id,
    counts: schema.campaigns.counts,
    titleFitPrompt: schema.campaigns.titleFitPrompt,
  }).from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  if (!campaign.titleFitPrompt?.trim()) return c.json({ error: "Save a title-fit prompt before running title fit." }, 409);
  const [companyFitJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      eq(schema.processingJobs.status, "completed"),
      sql`${schema.processingJobs.counts} ? 'companyFit'`,
    )).limit(1);
  if (!companyFitJob) {
    return c.json({ error: "Complete company fit before running title fit." }, 409);
  }
  const [activeJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      sql`${schema.processingJobs.status} in ('queued', 'running', 'paused')`,
    )).limit(1);
  if (activeJob) return c.json({ error: "A campaign job is already queued or running." }, 409);
  const [pending] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.leads)
    .where(and(
      eq(schema.leads.campaignId, campaignId),
      eq(schema.leads.companyFit, "fit"),
      eq(schema.leads.titleFit, "pending"),
      sql`${schema.leads.dropReason} is null`,
    ));
  const totalRows = Number(pending.count);
  if (!totalRows) return c.json({ error: "There are no company-fit leads waiting for title fit." }, 409);
  const [job] = await db.insert(schema.processingJobs).values({
    campaignId,
    status: "queued",
    stage: "title_fit",
    batchSize: 40,
    totalRows,
    lastCompletedRow: 0,
    counts: {},
  }).returning();
  await db.update(schema.campaigns).set({ status: "queued", updatedAt: new Date() })
    .where(eq(schema.campaigns.id, campaignId));
  return c.json({ job }, 202);
});

app.post("/api/campaigns/:id/post-fit-checks", async (c) => {
  const campaignId = c.req.param("id");
  const [campaign] = await db.select({ id: schema.campaigns.id, counts: schema.campaigns.counts })
    .from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  const [titleFitJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      eq(schema.processingJobs.status, "completed"),
      sql`${schema.processingJobs.counts} ? 'titleFit'`,
    )).limit(1);
  if (!titleFitJob) {
    return c.json({ error: "Complete title fit before running post-fit checks." }, 409);
  }
  const [activeJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      sql`${schema.processingJobs.status} in ('queued', 'running', 'paused')`,
    )).limit(1);
  if (activeJob) return c.json({ error: "A campaign job is already queued or running." }, 409);
  const [latestJob] = await db.select({ status: schema.processingJobs.status, stage: schema.processingJobs.stage })
    .from(schema.processingJobs).where(eq(schema.processingJobs.campaignId, campaignId))
    .orderBy(desc(schema.processingJobs.createdAt)).limit(1);
  const [pending] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.leads)
    .where(and(
      eq(schema.leads.campaignId, campaignId),
      eq(schema.leads.companyFit, "fit"),
      eq(schema.leads.titleFit, "fit"),
      eq(schema.leads.postFitChecked, false),
      sql`${schema.leads.dropReason} is null`,
    ));
  const totalRows = Number(pending.count);
  if (!totalRows && campaign.counts && Object.hasOwn(campaign.counts, "qualified")
    && !(latestJob?.status === "failed" && latestJob.stage === "post_fit_checks")) {
    return c.json({ error: "Post-fit checks have already completed." }, 409);
  }
  const [job] = await db.insert(schema.processingJobs).values({
    campaignId,
    status: "queued",
    stage: "post_fit_checks",
    batchSize: 500,
    totalRows,
    lastCompletedRow: 0,
    counts: {},
  }).returning();
  await db.update(schema.campaigns).set({ status: "queued", updatedAt: new Date() })
    .where(eq(schema.campaigns.id, campaignId));
  return c.json({ job }, 202);
});

app.get("/api/campaigns/:id/qualified-leads", async (c) => {
  const campaignId = c.req.param("id");
  const [campaign] = await db.select({ counts: schema.campaigns.counts })
    .from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  const [postFitJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      eq(schema.processingJobs.status, "completed"),
      sql`${schema.processingJobs.counts} ? 'qualified'`,
    )).limit(1);
  if (!postFitJob) {
    return c.json({ error: "The final list is available after post-fit checks complete." }, 409);
  }
  const requestedLimit = Number.parseInt(c.req.query("limit") ?? "25", 10);
  const requestedOffset = Number.parseInt(c.req.query("offset") ?? "0", 10);
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;
  const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
  const qualifiedWhere = and(
    eq(schema.leads.campaignId, campaignId),
    eq(schema.leads.companyFit, "fit"),
    eq(schema.leads.titleFit, "fit"),
    eq(schema.leads.postFitChecked, true),
    eq(schema.leads.domainCheckStatus, "matched"),
    sql`${schema.leads.dropReason} is null`,
  );
  const [total] = await db.select({ count: sql<number>`count(*)::int` })
    .from(schema.leads).where(qualifiedWhere);
  const leads = await db.select({
    id: schema.leads.id,
    email: schema.leads.email,
    firstName: schema.leads.firstName,
    lastName: schema.leads.lastName,
    fullName: schema.leads.fullName,
    title: schema.leads.title,
    company: schema.leads.company,
    companyDomain: schema.leads.companyDomain,
    companyFitReason: schema.leads.companyFitReason,
    titleFitReason: schema.leads.titleFitReason,
  }).from(schema.leads).where(qualifiedWhere)
    .orderBy(schema.leads.sourceRow).limit(limit).offset(offset);
  return c.json({ leads, total: Number(total.count), limit, offset });
});

app.get("/api/campaigns/:id/qualified-leads.csv", async (c) => {
  const campaignId = c.req.param("id");
  const [campaign] = await db.select({ counts: schema.campaigns.counts })
    .from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).limit(1);
  if (!campaign) return c.json({ error: "Campaign not found." }, 404);
  const [postFitJob] = await db.select({ id: schema.processingJobs.id })
    .from(schema.processingJobs).where(and(
      eq(schema.processingJobs.campaignId, campaignId),
      eq(schema.processingJobs.status, "completed"),
      sql`${schema.processingJobs.counts} ? 'qualified'`,
    )).limit(1);
  if (!postFitJob) {
    return c.json({ error: "The final list is available after post-fit checks complete." }, 409);
  }
  const qualifiedWhere = and(
    eq(schema.leads.campaignId, campaignId),
    eq(schema.leads.companyFit, "fit"),
    eq(schema.leads.titleFit, "fit"),
    eq(schema.leads.postFitChecked, true),
    eq(schema.leads.domainCheckStatus, "matched"),
    sql`${schema.leads.dropReason} is null`,
  );
  const headerRows = await db.selectDistinct({
    header: sql<string>`jsonb_object_keys(${schema.leads.rawData})`,
  }).from(schema.leads).where(qualifiedWhere);
  let headers = headerRows.map(({ header }) => header);
  if (!headers.length) {
    // Import retains all original columns in rawData, even on rejected leads.
    const [imported] = await db.select({ rawData: schema.leads.rawData }).from(schema.leads)
      .where(eq(schema.leads.campaignId, campaignId)).orderBy(asc(schema.leads.sourceRow)).limit(1);
    headers = Object.keys(imported?.rawData ?? {});
    if (!headers.length) {
      // A file containing only malformed records may have no saved lead rows.
      const [source] = await db.select().from(schema.campaignImports)
        .where(eq(schema.campaignImports.campaignId, campaignId)).limit(1);
      if (source?.csvObjectKey) headers = await readCsvHeaders(await openCsvObject(source.csvObjectKey));
      else if (source?.csvData) headers = await readCsvHeaders(Readable.from([source.csvData]));
    }
    if (!headers.length) return c.json({ error: "The source CSV headers are unavailable." }, 409);
  }
  const escapeCell = (value: unknown) => {
    let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (/^[\s]*[=+@\-\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  async function* csvRows() {
    yield `${headers.map(escapeCell).join(",")}\r\n`;
    let lastSourceRow = 0;
    while (true) {
      const batch = await db.select({ sourceRow: schema.leads.sourceRow, rawData: schema.leads.rawData }).from(schema.leads)
        .where(and(qualifiedWhere, gt(schema.leads.sourceRow, lastSourceRow)))
        .orderBy(asc(schema.leads.sourceRow)).limit(500);
      if (!batch.length) break;
      for (const { sourceRow, rawData } of batch) {
        yield `${headers.map((header) => escapeCell(rawData[header])).join(",")}\r\n`;
        lastSourceRow = sourceRow;
      }
      if (batch.length < 500) break;
    }
  }
  return c.body(Readable.toWeb(Readable.from(csvRows())), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="pippo-campaign-${campaignId}-qualified.csv"`,
    "Cache-Control": "no-store",
  });
});

app.post("/api/campaigns/:id/pause", async (c) => {
  const [job] = await db.update(schema.processingJobs)
    .set({ status: "paused", updatedAt: new Date() })
    .where(and(eq(schema.processingJobs.campaignId, c.req.param("id")), eq(schema.processingJobs.status, "running")))
    .returning();
  if (!job) return c.json({ error: "No running campaign job found." }, 409);
  await db.update(schema.campaigns).set({ status: "paused", updatedAt: new Date() })
    .where(eq(schema.campaigns.id, job.campaignId));
  return c.json({ job });
});

app.post("/api/campaigns/:id/resume", async (c) => {
  const [job] = await db.update(schema.processingJobs)
    .set({ status: "queued", updatedAt: new Date(), errorMessage: null })
    .where(and(eq(schema.processingJobs.campaignId, c.req.param("id")), eq(schema.processingJobs.status, "paused")))
    .returning();
  if (!job) return c.json({ error: "No paused campaign job found." }, 409);
  await db.update(schema.campaigns).set({ status: "queued", updatedAt: new Date() })
    .where(eq(schema.campaigns.id, job.campaignId));
  return c.json({ job }, 202);
});

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4000);
worker.start();
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Pippo API listening on http://localhost:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    worker.stop();
    void pool.end().finally(() => process.exit(0));
  });
}
