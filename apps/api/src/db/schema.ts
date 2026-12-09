import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  uniqueIndex,
  customType,
  boolean,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { CompanyEvidence, ReadinessConfig, ReadinessSummary } from "../readiness.js";

export const campaignStatus = pgEnum("campaign_status", [
  "draft",
  "queued",
  "processing",
  "paused",
  "completed",
  "failed",
]);

export const jobStatus = pgEnum("job_status", [
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
]);

export const processingStage = pgEnum("processing_stage", [
  "import",
  "preprocessing",
  "prompt_generation",
  "data_readiness",
  "company_fit",
  "title_fit",
  "post_fit_checks",
  "completed",
]);

export const fitStatus = pgEnum("fit_status", [
  "pending",
  "fit",
  "no_fit",
  "dropped",
]);

export type ProcessingCounts = {
  imported: number;
  importErrors: number;
  blankEmailDropped: number;
  malformedEmailDropped: number;
  duplicateEmailDropped: number;
  remainingAfterPreprocessing: number;
  companyFit: number;
  companyNoFit: number;
  titleFit: number;
  titleNoFit: number;
  personalEmailDropped: number;
  domainMismatchDropped: number;
  qualified: number;
  domainUnverified: number;
  dataReadiness: number;
};

export const campaigns = pgTable("campaigns", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  status: campaignStatus("status").default("draft").notNull(),
  icpFileName: text("icp_file_name"),
  icpText: text("icp_text"),
  companyFitPrompt: text("company_fit_prompt"),
  titleFitPrompt: text("title_fit_prompt"),
  readinessConfig: jsonb("readiness_config").$type<ReadinessConfig>(),
  readinessSummary: jsonb("readiness_summary").$type<ReadinessSummary>(),
  totalLeads: integer("total_leads").default(0).notNull(),
  counts: jsonb("counts").$type<Partial<ProcessingCounts>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const processingJobs = pgTable(
  "processing_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .references(() => campaigns.id, { onDelete: "cascade" })
      .notNull(),
    status: jobStatus("status").default("queued").notNull(),
    stage: processingStage("stage").default("import").notNull(),
    batchSize: integer("batch_size").default(100).notNull(),
    totalRows: integer("total_rows").default(0).notNull(),
    lastCompletedRow: integer("last_completed_row").default(0).notNull(),
    counts: jsonb("counts").$type<Partial<ProcessingCounts> & { providerRetryAtMs?: number }>(),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("processing_jobs_campaign_status_idx").on(table.campaignId, table.status),
  ],
);

export const leads = pgTable(
  "leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .references(() => campaigns.id, { onDelete: "cascade" })
      .notNull(),
    sourceRow: integer("source_row").notNull(),
    // Keep the full source row so unmodeled CSV columns survive import and export.
    rawData: jsonb("raw_data").$type<Record<string, unknown>>().notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    fullName: text("full_name"),
    email: text("email"),
    title: text("title"),
    company: text("company"),
    companyDomain: text("company_domain"),
    companyEvidence: jsonb("company_evidence").$type<CompanyEvidence>(),
    readinessStatus: text("readiness_status").$type<"unreviewed" | "ready" | "needs_review">().default("unreviewed").notNull(),
    missingFields: jsonb("missing_fields").$type<string[]>().default([]).notNull(),
    domainCheckStatus: text("domain_check_status").$type<"unverified" | "matched" | "mismatch">().default("unverified").notNull(),
    domainCheckReason: text("domain_check_reason"),
    domainCheckedAt: timestamp("domain_checked_at", { withTimezone: true }),
    companyDomainSource: text("company_domain_source").$type<"uploaded_csv" | "user_provided">().default("uploaded_csv").notNull(),
    companyFit: fitStatus("company_fit").default("pending").notNull(),
    companyFitReason: text("company_fit_reason"),
    titleFit: fitStatus("title_fit").default("pending").notNull(),
    titleFitReason: text("title_fit_reason"),
    postFitChecked: boolean("post_fit_checked").default(false).notNull(),
    dropReason: text("drop_reason"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("leads_campaign_row_idx").on(table.campaignId, table.sourceRow),
    index("leads_campaign_email_idx").on(table.campaignId, table.email),
    index("leads_campaign_fit_idx").on(table.campaignId, table.companyFit, table.titleFit),
    // Keep pending batch selection ordered without scanning completed or unready leads.
    index("leads_pending_company_by_row_idx")
      .on(table.campaignId, table.readinessStatus, table.sourceRow)
      .where(sql`${table.companyFit} = 'pending' AND ${table.dropReason} IS NULL`),
    index("leads_campaign_readiness_idx").on(table.campaignId, table.readinessStatus, table.sourceRow),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// Keep source CSV data durable so imports can resume after an API restart.
export const campaignImports = pgTable("campaign_imports", {
  campaignId: uuid("campaign_id")
    .references(() => campaigns.id, { onDelete: "cascade" })
    .primaryKey(),
  csvFileName: text("csv_file_name").notNull(),
  // Nullable for new object-store uploads; retained for legacy campaign files.
  csvData: bytea("csv_data"),
  csvObjectKey: text("csv_object_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const importErrors = pgTable(
  "import_errors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .references(() => campaigns.id, { onDelete: "cascade" })
      .notNull(),
    rowNumber: integer("row_number"),
    message: text("message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("import_errors_campaign_idx").on(table.campaignId)],
);
