import { Readable } from "node:stream";
import { Parser } from "csv-parse";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./db/schema.js";
import { generateQualificationPrompts } from "./prompts.js";
import { emptyResultCounts } from "./empty-results.js";
import { classifyCompanyBatch, companyFacts } from "./company-fit.js";
import { classifyTitleBatch } from "./title-fit.js";
import type { FitDecision } from "./fit-results.js";
import {
  cleanPostFitNameFields,
  emailDomainMatchesCompany,
  isPersonalEmailProvider,
  normalizeDomain,
} from "./post-fit.js";

type Db = NodePgDatabase<typeof schema>;
type Counts = {
  imported: number;
  importErrors: number;
  blankEmailDropped: number;
  malformedEmailDropped: number;
  duplicateEmailDropped: number;
  remainingAfterPreprocessing: number;
};
type SkippedRow = { rowNumber: number; message: string };

const emptyCounts = (): Counts => ({
  imported: 0,
  importErrors: 0,
  blankEmailDropped: 0,
  malformedEmailDropped: 0,
  duplicateEmailDropped: 0,
  remainingAfterPreprocessing: 0,
});

const normalizeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const firstValue = (entries: Map<string, string>, candidates: string[]) => {
  for (const candidate of candidates) {
    const value = entries.get(normalizeKey(candidate))?.trim();
    if (value) return value;
  }
  return null;
};

function mapLead(row: Record<string, string>) {
  const entries = new Map(Object.entries(row).map(([key, value]) => [normalizeKey(key), value]));
  const email = firstValue(entries, ["email", "email address", "work email", "business email"]);
  const firstName = firstValue(entries, ["first name", "first"]);
  const lastName = firstValue(entries, ["last name", "last"]);
  const fullName = firstValue(entries, ["full name", "name", "contact name"])
    ?? ([firstName, lastName].filter(Boolean).join(" ") || null);
  const company = firstValue(entries, ["company", "company name", "organization", "account name"]);
  const domainValue = firstValue(entries, ["company domain", "domain", "company website", "website", "organization website"]);
  let companyDomain: string | null = null;
  if (domainValue) {
    try {
      companyDomain = new URL(domainValue.includes("://") ? domainValue : `https://${domainValue}`).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      companyDomain = domainValue.toLowerCase().replace(/^www\./, "");
    }
  }
  return {
    rawData: row,
    firstName,
    lastName,
    fullName,
    email: email?.toLowerCase() ?? null,
    title: firstValue(entries, ["title", "job title", "position"]),
    company,
    companyDomain,
  };
}

export class ImportWorker {
  private timer: NodeJS.Timeout | undefined;
  private active = false;
  private stopped = false;

  constructor(private readonly db: Db) {}

  start() {
    this.stopped = false;
    void this.recoverInterruptedJobs();
    this.timer = setInterval(() => void this.pump(), 1_000);
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  private async recoverInterruptedJobs() {
    await this.db.update(schema.processingJobs)
      .set({ status: "queued", updatedAt: new Date() })
      .where(eq(schema.processingJobs.status, "running"));
    await this.pump();
  }

  private async pump() {
    if (this.active || this.stopped) return;
    const [job] = await this.db.select().from(schema.processingJobs)
      .where(eq(schema.processingJobs.status, "queued"))
      .orderBy(asc(schema.processingJobs.createdAt)).limit(1);
    if (!job) return;
    this.active = true;
    try {
      await this.run(job.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Import failed";
      const failed = await this.db.transaction(async (tx) => {
        const [updated] = await tx.update(schema.processingJobs)
          .set({ status: "failed", errorMessage: message.slice(0, 1000), updatedAt: new Date() })
          .where(and(eq(schema.processingJobs.id, job.id), eq(schema.processingJobs.status, "running")))
          .returning({ id: schema.processingJobs.id });
        if (!updated) return false;
        await tx.update(schema.campaigns)
          .set({ status: "failed", updatedAt: new Date() })
          .where(eq(schema.campaigns.id, job.campaignId));
        return true;
      });
      if (failed) console.error(`Processing job ${job.id} failed: ${message}`);
    } finally {
      this.active = false;
    }
  }

  private async run(jobId: string) {
    const [job] = await this.db.select().from(schema.processingJobs)
      .where(eq(schema.processingJobs.id, jobId)).limit(1);
    if (!job || job.status !== "queued") return;
    const claimed = await this.db.transaction(async (tx) => {
      const [updated] = await tx.update(schema.processingJobs).set({
        status: "running",
        startedAt: job.startedAt ?? new Date(),
        updatedAt: new Date(),
        errorMessage: null,
      }).where(and(eq(schema.processingJobs.id, jobId), eq(schema.processingJobs.status, "queued")))
        .returning({ id: schema.processingJobs.id });
      if (!updated) return false;
      await tx.update(schema.campaigns).set({ status: "processing", updatedAt: new Date() })
        .where(eq(schema.campaigns.id, job.campaignId));
      return true;
    });
    if (!claimed) return;
    if (job.stage === "company_fit") {
      await this.processCompanyFit(job);
      return;
    }
    if (job.stage === "title_fit") {
      await this.processTitleFit(job);
      return;
    }
    if (job.stage === "post_fit_checks") {
      await this.processPostFitChecks(job);
      return;
    }
    const [source] = await this.db.select().from(schema.campaignImports)
      .where(eq(schema.campaignImports.campaignId, job.campaignId)).limit(1);
    if (!source) throw new Error("Uploaded CSV source is missing");

    const prior = (job.counts ?? {}) as Partial<Counts>;
    const counts = { ...emptyCounts(), ...prior };
    const previouslySeen = await this.db.select({ email: schema.leads.email })
      .from(schema.leads)
      .where(and(eq(schema.leads.campaignId, job.campaignId), isNotNull(schema.leads.email)));
    const seenEmails = new Set(previouslySeen.map(({ email }) => email?.toLowerCase()).filter((email): email is string => Boolean(email)));
    const skipped: SkippedRow[] = [];
    let skippedIndex = 0;
    let batch: Array<ReturnType<typeof mapLead> & { campaignId: string; sourceRow: number; companyFit: "pending" | "dropped"; titleFit: "pending" | "dropped"; dropReason: string | null }> = [];
    let batchErrors: SkippedRow[] = [];
    let batchCounts = emptyCounts();
    let lastLine = job.lastCompletedRow;

    const flush = async () => {
      if (!batch.length && !batchErrors.length && lastLine <= job.lastCompletedRow) return;
      const [current] = await this.db.select({ status: schema.processingJobs.status })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, jobId)).limit(1);
      if (!current || current.status === "paused") {
        await this.db.update(schema.campaigns).set({ status: "paused", updatedAt: new Date() })
          .where(eq(schema.campaigns.id, job.campaignId));
        batch = [];
        batchErrors = [];
        return;
      }

      await this.db.transaction(async (tx) => {
        if (batch.length) {
          await tx.insert(schema.leads).values(batch).onConflictDoNothing();
        }
        if (batchErrors.length) {
          await tx.insert(schema.importErrors).values(batchErrors.map((item) => ({
            campaignId: job.campaignId,
            rowNumber: item.rowNumber,
            message: item.message.slice(0, 500),
          })));
        }
        const merged = Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, value + batchCounts[key as keyof Counts]])) as Counts;
        await tx.update(schema.processingJobs).set({
          status: "running",
          stage: "preprocessing",
          lastCompletedRow: Math.max(lastLine, job.lastCompletedRow),
          counts: merged,
          updatedAt: new Date(),
        }).where(eq(schema.processingJobs.id, jobId));
        await tx.update(schema.campaigns).set({
          status: "processing",
          totalLeads: merged.imported,
          counts: merged,
          updatedAt: new Date(),
        }).where(eq(schema.campaigns.id, job.campaignId));
      });
      for (const key of Object.keys(counts) as Array<keyof Counts>) counts[key] += batchCounts[key];
      batch = [];
      batchErrors = [];
      batchCounts = emptyCounts();
    };

    const parser = Readable.from([source.csvData]).pipe(new Parser({
      bom: true,
      columns: (headers: string[]) => headers.map((header) => header.trim()),
      skip_empty_lines: true,
      skip_records_with_error: true,
      info: true,
      on_skip: (error) => {
        if (error) {
          const detail = error as Error & { lines?: number; line?: number };
          skipped.push({ rowNumber: detail.lines ?? detail.line ?? lastLine + 1, message: detail.message });
        }
      },
    }));

    try {
      for await (const item of parser as AsyncIterable<{ record: Record<string, string>; info: { lines: number } }>) {
        const rowNumber = item.info.lines;
        while (skippedIndex < skipped.length) {
          const error = skipped[skippedIndex++];
          if (error.rowNumber > job.lastCompletedRow) {
            batchErrors.push(error);
            batchCounts.importErrors += 1;
            lastLine = Math.max(lastLine, error.rowNumber);
          }
        }
        if (rowNumber <= job.lastCompletedRow) continue;
        const lead = mapLead(item.record);
        const email = lead.email;
        let dropReason: string | null = null;
        if (!email) {
          dropReason = "blank_email";
          batchCounts.blankEmailDropped += 1;
        } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          dropReason = "malformed_email";
          batchCounts.malformedEmailDropped += 1;
        } else if (seenEmails.has(email)) {
          dropReason = "duplicate_email";
          batchCounts.duplicateEmailDropped += 1;
        } else {
          seenEmails.add(email);
          batchCounts.remainingAfterPreprocessing += 1;
        }
        batch.push({
          ...lead,
          campaignId: job.campaignId,
          sourceRow: rowNumber,
          companyFit: dropReason ? "dropped" : "pending",
          titleFit: dropReason ? "dropped" : "pending",
          dropReason,
        });
        batchCounts.imported += 1;
        lastLine = Math.max(lastLine, rowNumber);
        if (batch.length + batchErrors.length >= job.batchSize) await flush();
        if (this.stopped) return;
      }
      while (skippedIndex < skipped.length) {
        const error = skipped[skippedIndex++];
        if (error.rowNumber > job.lastCompletedRow) {
          batchErrors.push(error);
          batchCounts.importErrors += 1;
          lastLine = Math.max(lastLine, error.rowNumber);
        }
      }
      await flush();
      const [current] = await this.db.select({ status: schema.processingJobs.status })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, jobId)).limit(1);
      if (current?.status === "paused") return;
      const [campaign] = await this.db.select({
        icpText: schema.campaigns.icpText,
        companyFitPrompt: schema.campaigns.companyFitPrompt,
        titleFitPrompt: schema.campaigns.titleFitPrompt,
      }).from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
      if (!campaign?.icpText) throw new Error("Campaign ICP text is missing");
      await this.db.update(schema.processingJobs).set({ stage: "prompt_generation", updatedAt: new Date() })
        .where(eq(schema.processingJobs.id, jobId));
      const generatedPrompts = generateQualificationPrompts(campaign.icpText);
      await this.db.transaction(async (tx) => {
        await tx.update(schema.campaigns).set({
          companyFitPrompt: campaign.companyFitPrompt ?? generatedPrompts.companyFitPrompt,
          titleFitPrompt: campaign.titleFitPrompt ?? generatedPrompts.titleFitPrompt,
          updatedAt: new Date(),
        }).where(eq(schema.campaigns.id, job.campaignId));
        await tx.update(schema.processingJobs).set({
          status: "completed", stage: "completed", completedAt: new Date(), updatedAt: new Date(),
        }).where(eq(schema.processingJobs.id, jobId));
        await tx.update(schema.campaigns).set({ status: "completed", updatedAt: new Date() })
          .where(eq(schema.campaigns.id, job.campaignId));
      });
    } finally {
      parser.destroy();
    }
  }

  /** Commit decisions and counters together before requesting unresolved candidates. */
  private async saveFitDecisions(
    job: typeof schema.processingJobs.$inferSelect,
    stage: "company_fit" | "title_fit",
    decisions: FitDecision[],
  ): Promise<boolean> {
    if (this.stopped) return false;
    return this.db.transaction(async (tx) => {
      const [activeJob] = await tx.select().from(schema.processingJobs)
        .where(eq(schema.processingJobs.id, job.id)).for("update");
      if (!activeJob || activeJob.status !== "running") return false;
      const fitColumn = stage === "company_fit" ? sql`company_fit` : sql`title_fit`;
      const reasonColumn = stage === "company_fit" ? sql`company_fit_reason` : sql`title_fit_reason`;
      const rows = decisions.map((decision) => sql`(
        ${decision.id}::uuid, ${decision.decision}::fit_status, ${decision.reason}::text
      )`);
      const applied = await tx.execute(sql`UPDATE leads AS lead SET
        ${fitColumn} = decision.decision,
        ${reasonColumn} = decision.reason,
        processed_at = now()
      FROM (VALUES ${sql.join(rows, sql`, `)}) AS decision(id, decision, reason)
      WHERE lead.id = decision.id AND lead.campaign_id = ${job.campaignId}::uuid
        AND lead.${fitColumn} = 'pending'
      RETURNING decision.decision`);
      const fit = applied.rows.filter((row) => row.decision === "fit").length;
      const noFit = applied.rows.length - fit;
      const fitKey = stage === "company_fit" ? "companyFit" : "titleFit";
      const noFitKey = stage === "company_fit" ? "companyNoFit" : "titleNoFit";
      const counts = {
        ...(activeJob.counts ?? {}),
        [fitKey]: Number(activeJob.counts?.[fitKey] ?? 0) + fit,
        [noFitKey]: Number(activeJob.counts?.[noFitKey] ?? 0) + noFit,
      };
      // Lock campaign counters too: only newly updated rows contribute on replay.
      const [campaign] = await tx.select({ counts: schema.campaigns.counts })
        .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).for("update");
      await tx.update(schema.processingJobs).set({
        counts, lastCompletedRow: activeJob.lastCompletedRow + applied.rows.length, updatedAt: new Date(),
      }).where(eq(schema.processingJobs.id, job.id));
      await tx.update(schema.campaigns).set({
        counts: {
          ...(campaign?.counts ?? {}),
          [fitKey]: Number(campaign?.counts?.[fitKey] ?? 0) + fit,
          [noFitKey]: Number(campaign?.counts?.[noFitKey] ?? 0) + noFit,
        },
        updatedAt: new Date(),
      }).where(eq(schema.campaigns.id, job.campaignId));
      return true;
    });
  }

  private async processCompanyFit(job: typeof schema.processingJobs.$inferSelect) {
    const apiKey = process.env.LLM_API_KEY;
    const model = process.env.LLM_MODEL;
    if (!apiKey || !model) throw new Error("Company-fit requires LLM_API_KEY and LLM_MODEL in the API environment.");
    const [campaign] = await this.db.select({ companyFitPrompt: schema.campaigns.companyFitPrompt })
      .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
    if (!campaign?.companyFitPrompt?.trim()) throw new Error("Save a company-fit prompt before running company fit.");

    const batchSize = Math.min(Math.max(job.batchSize, 1), 10);
    while (!this.stopped) {
      const [current] = await this.db.select({ status: schema.processingJobs.status })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
      if (!current || current.status !== "running") return;
      const batch = await this.db.select({
        id: schema.leads.id,
        company: schema.leads.company,
        companyDomain: schema.leads.companyDomain,
        rawData: schema.leads.rawData,
      }).from(schema.leads)
        .where(and(
          eq(schema.leads.campaignId, job.campaignId),
          eq(schema.leads.companyFit, "pending"),
          sql`${schema.leads.dropReason} is null`,
        ))
        .orderBy(asc(schema.leads.sourceRow)).limit(batchSize);
      if (!batch.length) break;

      await classifyCompanyBatch({
        onDecisions: (decisions) => this.saveFitDecisions(job, "company_fit", decisions),
        prompt: campaign.companyFitPrompt,
        apiKey,
        model,
        baseUrl: process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
        candidates: batch.map((lead) => ({
          id: lead.id,
          company: lead.company,
          domain: lead.companyDomain,
          facts: companyFacts(lead.rawData ?? {}),
        })),
      });
      if (this.stopped) return;
    }

    if (this.stopped) return;
    const [current] = await this.db.select({ status: schema.processingJobs.status })
      .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
    if (!current || current.status !== "running") return;
    await this.db.transaction(async (tx) => {
      const [activeJob] = await tx.select({ status: schema.processingJobs.status, counts: schema.processingJobs.counts })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).for("update");
      if (this.stopped || !activeJob || activeJob.status !== "running") return;
      const [fitTotals] = await tx.select({
        fit: sql<number>`count(*) filter (where ${schema.leads.companyFit} = 'fit')::int`,
        noFit: sql<number>`count(*) filter (where ${schema.leads.companyFit} = 'no_fit')::int`,
      }).from(schema.leads).where(eq(schema.leads.campaignId, job.campaignId));
      const emptyCounts = emptyResultCounts("company_fit", Number(fitTotals.fit));
      const [currentCampaign] = await tx.select({ counts: schema.campaigns.counts })
        .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
      await tx.update(schema.processingJobs).set({
        status: "completed",
        stage: "completed",
        counts: { ...activeJob.counts, ...emptyCounts },
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(eq(schema.processingJobs.id, job.id), eq(schema.processingJobs.status, "running")));
      await tx.update(schema.campaigns).set({
        status: "completed",
        counts: { ...(currentCampaign?.counts ?? {}), companyFit: Number(fitTotals.fit), companyNoFit: Number(fitTotals.noFit), ...emptyCounts },
        updatedAt: new Date(),
      })
        .where(eq(schema.campaigns.id, job.campaignId));
    });
  }

  private async processTitleFit(job: typeof schema.processingJobs.$inferSelect) {
    const apiKey = process.env.LLM_API_KEY;
    const model = process.env.LLM_MODEL;
    if (!apiKey || !model) throw new Error("Title fit requires LLM_API_KEY and LLM_MODEL in the API environment.");
    const [campaign] = await this.db.select({ titleFitPrompt: schema.campaigns.titleFitPrompt })
      .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
    if (!campaign?.titleFitPrompt?.trim()) throw new Error("Save a title-fit prompt before running title fit.");

    const batchSize = Math.min(Math.max(job.batchSize, 1), 40);
    while (!this.stopped) {
      const [current] = await this.db.select({ status: schema.processingJobs.status })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
      if (!current || current.status !== "running") return;
      const batch = await this.db.select({
        id: schema.leads.id,
        title: schema.leads.title,
      }).from(schema.leads).where(and(
        eq(schema.leads.campaignId, job.campaignId),
        eq(schema.leads.companyFit, "fit"),
        eq(schema.leads.titleFit, "pending"),
        sql`${schema.leads.dropReason} is null`,
      )).orderBy(asc(schema.leads.sourceRow)).limit(batchSize);
      if (!batch.length) break;

      const missingTitles = batch.filter((lead) => !lead.title?.trim());
      const withTitles = batch.filter((lead): lead is typeof lead & { title: string } => Boolean(lead.title?.trim()));
      if (missingTitles.length && !await this.saveFitDecisions(job, "title_fit", missingTitles.map(({ id }) => ({
        id, decision: "no_fit" as const, reason: "Job title is missing.",
      })))) return;
      if (withTitles.length) await classifyTitleBatch({
        prompt: campaign.titleFitPrompt,
        apiKey,
        model,
        baseUrl: process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
        candidates: withTitles.map(({ id, title }) => ({ id, title })),
        onDecisions: (decisions) => this.saveFitDecisions(job, "title_fit", decisions),
      });
      if (this.stopped) return;
    }

    if (this.stopped) return;
    const [current] = await this.db.select({ status: schema.processingJobs.status })
      .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
    if (!current || current.status !== "running") return;
    await this.db.transaction(async (tx) => {
      const [activeJob] = await tx.select({ status: schema.processingJobs.status, counts: schema.processingJobs.counts })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).for("update");
      if (this.stopped || !activeJob || activeJob.status !== "running") return;
      const [totals] = await tx.select({
        fit: sql<number>`count(*) filter (where ${schema.leads.titleFit} = 'fit')::int`,
        noFit: sql<number>`count(*) filter (where ${schema.leads.titleFit} = 'no_fit')::int`,
      }).from(schema.leads).where(and(
        eq(schema.leads.campaignId, job.campaignId),
        eq(schema.leads.companyFit, "fit"),
      ));
      const emptyCounts = emptyResultCounts("title_fit", Number(totals.fit));
      const [currentCampaign] = await tx.select({ counts: schema.campaigns.counts })
        .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
      await tx.update(schema.processingJobs).set({
        status: "completed",
        stage: "completed",
        counts: { ...activeJob.counts, ...emptyCounts },
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(eq(schema.processingJobs.id, job.id), eq(schema.processingJobs.status, "running")));
      await tx.update(schema.campaigns).set({
        status: "completed",
        counts: { ...(currentCampaign?.counts ?? {}), titleFit: Number(totals.fit), titleNoFit: Number(totals.noFit), ...emptyCounts },
        updatedAt: new Date(),
      })
        .where(eq(schema.campaigns.id, job.campaignId));
    });
  }

  private async processPostFitChecks(job: typeof schema.processingJobs.$inferSelect) {
    const batchSize = Math.min(Math.max(job.batchSize, 1), 1_000);
    const counts = {
      personalEmailDropped: Number(job.counts?.personalEmailDropped ?? 0),
      domainMismatchDropped: Number(job.counts?.domainMismatchDropped ?? 0),
      qualified: Number(job.counts?.qualified ?? 0),
    };
    let checked = job.lastCompletedRow;
    while (!this.stopped) {
      const [current] = await this.db.select({ status: schema.processingJobs.status })
        .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
      if (!current || current.status !== "running") return;
      const batch = await this.db.select({
        id: schema.leads.id,
        email: schema.leads.email,
        companyDomain: schema.leads.companyDomain,
        firstName: schema.leads.firstName,
        lastName: schema.leads.lastName,
        fullName: schema.leads.fullName,
        company: schema.leads.company,
        rawData: schema.leads.rawData,
      }).from(schema.leads).where(and(
        eq(schema.leads.campaignId, job.campaignId),
        eq(schema.leads.companyFit, "fit"),
        eq(schema.leads.titleFit, "fit"),
        eq(schema.leads.postFitChecked, false),
        sql`${schema.leads.dropReason} is null`,
      )).orderBy(asc(schema.leads.sourceRow)).limit(batchSize);
      if (!batch.length) break;

      const checkedAt = new Date();
      const decisions = batch.map((lead) => {
        const companyDomain = normalizeDomain(lead.companyDomain);
        const emailDomain = normalizeDomain(lead.email?.split("@").at(-1));
        let dropReason: string | null = null;
        if (emailDomain && isPersonalEmailProvider(emailDomain, companyDomain)) {
          dropReason = "personal_email";
        } else if (emailDomain && !emailDomainMatchesCompany(emailDomain, companyDomain)) {
          dropReason = "domain_mismatch";
        }
        const cleaned = cleanPostFitNameFields(lead);
        return { id: lead.id, dropReason, ...cleaned };
      });
      const batchPersonalEmailDropped = decisions.filter(({ dropReason }) => dropReason === "personal_email").length;
      const batchDomainMismatchDropped = decisions.filter(({ dropReason }) => dropReason === "domain_mismatch").length;
      const batchQualified = decisions.length - batchPersonalEmailDropped - batchDomainMismatchDropped;
      counts.personalEmailDropped += batchPersonalEmailDropped;
      counts.domainMismatchDropped += batchDomainMismatchDropped;
      counts.qualified += batchQualified;
      checked += decisions.length;

      await this.db.transaction(async (tx) => {
        const decisionRows = decisions.map((result) => sql`(
          ${result.id}::uuid,
          ${result.firstName}::text,
          ${result.lastName}::text,
          ${result.fullName}::text,
          ${result.company}::text,
          ${JSON.stringify(result.rawData)}::jsonb,
          ${result.dropReason}::text
        )`);
        await tx.execute(sql`UPDATE leads AS lead SET
          first_name = decision.first_name,
          last_name = decision.last_name,
          full_name = decision.full_name,
          company = decision.company,
          raw_data = decision.raw_data,
          drop_reason = decision.drop_reason,
          post_fit_checked = true,
          processed_at = ${checkedAt}
        FROM (VALUES ${sql.join(decisionRows, sql`, `)}) AS decision(
          id, first_name, last_name, full_name, company, raw_data, drop_reason
        )
        WHERE lead.id = decision.id AND lead.post_fit_checked = false`);
        const [currentCampaign] = await tx.select({ counts: schema.campaigns.counts })
          .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
        await tx.update(schema.processingJobs).set({
          status: "running",
          stage: "post_fit_checks",
          lastCompletedRow: checked,
          counts,
          updatedAt: new Date(),
        }).where(eq(schema.processingJobs.id, job.id));
        await tx.update(schema.campaigns).set({
          status: "processing",
          counts: {
            ...(currentCampaign?.counts ?? {}),
            personalEmailDropped: Number(currentCampaign?.counts?.personalEmailDropped ?? 0) + batchPersonalEmailDropped,
            domainMismatchDropped: Number(currentCampaign?.counts?.domainMismatchDropped ?? 0) + batchDomainMismatchDropped,
            qualified: Number(currentCampaign?.counts?.qualified ?? 0) + batchQualified,
          },
          updatedAt: new Date(),
        }).where(eq(schema.campaigns.id, job.campaignId));
      });
      if (this.stopped) return;
    }

    const [current] = await this.db.select({ status: schema.processingJobs.status })
      .from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id)).limit(1);
    if (!current || current.status !== "running") return;
    await this.db.transaction(async (tx) => {
      const [currentCampaign] = await tx.select({ counts: schema.campaigns.counts })
        .from(schema.campaigns).where(eq(schema.campaigns.id, job.campaignId)).limit(1);
      await tx.update(schema.processingJobs).set({
        status: "completed",
        stage: "completed",
        lastCompletedRow: checked,
        counts,
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(schema.processingJobs.id, job.id));
      await tx.update(schema.campaigns).set({
        status: "completed",
        counts: currentCampaign?.counts ?? {},
        updatedAt: new Date(),
      }).where(eq(schema.campaigns.id, job.campaignId));
    });
  }
}
