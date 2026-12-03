import { integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const campaignStatus = pgEnum("campaign_status", ["draft", "processing", "completed", "failed"]);
export const fitStatus = pgEnum("fit_status", ["pending", "fit", "no_fit", "dropped"]);

export const campaigns = pgTable("campaigns", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  status: campaignStatus("status").default("draft").notNull(),
  icpText: text("icp_text"),
  companyFitPrompt: text("company_fit_prompt"),
  titleFitPrompt: text("title_fit_prompt"),
  totalLeads: integer("total_leads").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const leads = pgTable("leads", {
  id: uuid("id").defaultRandom().primaryKey(),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }).notNull(),
  sourceRow: integer("source_row").notNull(),
  rawData: jsonb("raw_data").$type<Record<string, unknown>>().notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  email: text("email"),
  company: text("company"),
  title: text("title"),
  companyFit: fitStatus("company_fit").default("pending").notNull(),
  titleFit: fitStatus("title_fit").default("pending").notNull(),
  dropReason: text("drop_reason"),
  processedAt: timestamp("processed_at", { withTimezone: true }),
});

export const importErrors = pgTable("import_errors", {
  id: uuid("id").defaultRandom().primaryKey(),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }).notNull(),
  rowNumber: integer("row_number"),
  message: text("message").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
