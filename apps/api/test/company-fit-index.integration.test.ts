import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "../src/db/schema.js";
import { ImportWorker } from "../src/worker.js";
import { suggestMapping } from "../src/readiness.js";

// Explicit opt-in; every run creates and drops its own database. Never load .env.
const databaseUrl = process.env.PIPPO_INDEX_TEST_DATABASE_URL;
const migrationFolder = join(__dirname, "../drizzle");
const indexName = "leads_pending_company_by_row_idx";
const size = 35_788;
type Plan = { [key: string]: unknown; "Node Type": string; "Index Name"?: string; Plans?: Plan[] };
type Explanation = { Plan: Plan; "Execution Time": number };
const indexes = (plan: Plan): string[] => [
  ...(plan["Index Name"] ? [plan["Index Name"]] : []),
  ...(plan.Plans ?? []).flatMap(indexes),
];

test("company-fit partial index: migration, active query plans, and full worker equivalence", {
  skip: !databaseUrl && "Set PIPPO_INDEX_TEST_DATABASE_URL to an isolated local test database",
  timeout: 300_000,
}, async (t) => {
  const url = new URL(databaseUrl!);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Only a loopback database is allowed");
  assert.match(url.pathname, /^\/pippo_index_test(?:_[a-z0-9_]+)?$/, "Use a dedicated pippo_index_test database");
  const admin = new Pool({ connectionString: url.toString() });
  const name = `pippo_index_test_${randomUUID().replaceAll("-", "")}`;
  const temporary = await mkdtemp(join(tmpdir(), "pippo-index-migrations-"));
  let pool: Pool | undefined;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.toString() });
    const db = drizzle(pool, { schema });
    // Upgrade a real pre-index schema, rather than only testing a fresh CREATE TABLE.
    await cp(migrationFolder, temporary, { recursive: true });
    const journalPath = join(temporary, "meta/_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const target = journal.entries.findIndex(({ tag }) => tag === "0009_pending_company_batch_index");
    assert.ok(target >= 0);
    journal.entries = journal.entries.slice(0, target);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(db, { migrationsFolder: temporary });

    const [baseline, indexed, other] = await db.insert(schema.campaigns).values([
      { name: "Index test baseline" }, { name: "Index test indexed" }, { name: "Index test eligibility" },
    ]).returning();
    for (const campaign of [baseline, indexed]) {
      await db.update(schema.campaigns).set({
        companyFitPrompt: "Match plumbing companies for local performance testing.",
        readinessConfig: { mapping: suggestMapping([]), required: [], criteria: { industries: [], countries: [], employeeMin: null, employeeMax: null } },
      }).where(eq(schema.campaigns.id, campaign.id));
      await pool.query(`INSERT INTO leads (campaign_id, source_row, company, company_domain, raw_data, company_evidence, readiness_status)
        SELECT $1, n, 'Fixture ' || n, 'fixture.example',
          jsonb_build_object('description', repeat('Local fixture data. ', 30)),
          '{"industry":"plumbing","employeeCount":"50"}'::jsonb, 'ready'
        FROM generate_series(1, $2::int) n`, [campaign.id, size]);
    }
    const selectBatch = (campaignId: string) => db.select({
      id: schema.leads.id, company: schema.leads.company,
      companyDomain: schema.leads.companyDomain, companyEvidence: schema.leads.companyEvidence,
    }).from(schema.leads).where(and(
      eq(schema.leads.campaignId, campaignId), eq(schema.leads.companyFit, "pending"),
      eq(schema.leads.readinessStatus, "ready"), sql`${schema.leads.dropReason} IS NULL`,
    )).orderBy(asc(schema.leads.sourceRow)).limit(10);
    const samplePlans = async (campaignId: string, requireIndex: boolean) => {
      const samples = [];
      for (const processed of [0, 18_000, 34_000]) {
        await pool!.query("UPDATE leads SET company_fit = CASE WHEN source_row <= $2 THEN 'no_fit'::fit_status ELSE 'pending'::fit_status END WHERE campaign_id=$1", [campaignId, processed]);
        await pool!.query("ANALYZE leads");
        const query = selectBatch(campaignId);
        // Warm once, then measure several plans; never force enable_seqscan off.
        await query;
        const times = [];
        let explanation: Explanation | undefined;
        for (let run = 0; run < 5; run++) {
          const result = await db.execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.getSQL()}`);
          explanation = (result.rows[0]["QUERY PLAN"] as Explanation[])[0];
          times.push(explanation["Execution Time"]);
        }
        if (requireIndex) assert.ok(indexes(explanation!.Plan).includes(indexName), "Planner should use the pending index at every checkpoint");
        times.sort((a, b) => a - b);
        samples.push({ processed, medianMs: times[2], plan: explanation!.Plan });
      }
      await pool!.query("UPDATE leads SET company_fit='pending' WHERE campaign_id=$1", [campaignId]);
      return samples;
    };
    const beforePlans = await samplePlans(baseline.id, false);
    console.log("Index benchmark: baseline query plans collected");

    // Exercise the actual worker, persistence, and completion code with deterministic
    // model responses. No API server, object storage, or external LLM is contacted.
    const previousEnv = Object.fromEntries(["LLM_API_KEY", "LLM_MODEL", "LLM_BASE_URL"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { LLM_API_KEY: "local-test", LLM_MODEL: "local-test", LLM_BASE_URL: "http://localhost.invalid/v1" });
    let seen = new Set<string>();
    let requests = 0;
    t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const candidates = JSON.parse(body.messages[1].content.split("Candidate companies:\n")[1]) as Array<{ id: string; company: string }>;
      requests++;
      for (const item of candidates) { assert.ok(!seen.has(item.id), "Completed leads must not be scored twice"); seen.add(item.id); }
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        results: candidates.map(({ id, company }) => ({ id, decision: Number(company.split(" ")[1]) % 2 ? "fit" : "no_fit", reason: "Local deterministic fixture." })),
      }) } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const runWorker = async (campaignId: string) => {
      seen = new Set(); requests = 0;
      const [job] = await db.insert(schema.processingJobs).values({ campaignId, stage: "company_fit", status: "running", batchSize: 10, totalRows: size, counts: {} }).returning();
      const worker = new ImportWorker(db);
      const started = performance.now();
      await (worker as unknown as { processCompanyFit: (input: typeof job) => Promise<void> }).processCompanyFit(job);
      const durationMs = performance.now() - started;
      const [finished] = await db.select().from(schema.processingJobs).where(eq(schema.processingJobs.id, job.id));
      assert.equal(finished.status, "completed");
      assert.equal(finished.lastCompletedRow, size);
      assert.equal(seen.size, size);
      assert.equal(requests, Math.ceil(size / 10));
      return { durationMs, requests, counts: finished.counts };
    };
    let beforeWorker, afterWorker;
    try {
      beforeWorker = await runWorker(baseline.id);
      console.log(`Index benchmark: baseline worker finished in ${Math.round(beforeWorker.durationMs)} ms`);
      const previousRows = await pool.query("SELECT count(*)::int AS count, sum(source_row)::bigint AS source_sum FROM leads");
      await migrate(db, { migrationsFolder: migrationFolder });
      // Re-running the migrator must not attempt to recreate the index.
      await migrate(db, { migrationsFolder: migrationFolder });
      const afterRows = await pool.query("SELECT count(*)::int AS count, sum(source_row)::bigint AS source_sum FROM leads");
      assert.deepEqual(afterRows.rows, previousRows.rows, "Index migration must preserve existing leads");
      const definition = await pool.query("SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname=$1", [indexName]);
      assert.equal(definition.rowCount, 1);
      assert.match(definition.rows[0].indexdef, /campaign_id, readiness_status, source_row/);
      assert.match(definition.rows[0].indexdef, /company_fit = 'pending'/);
      assert.match(definition.rows[0].indexdef, /drop_reason IS NULL/);
      const afterPlans = await samplePlans(indexed.id, true);
      afterWorker = await runWorker(indexed.id);
      assert.deepEqual(afterWorker.counts, beforeWorker.counts);
      const outcomes = await pool.query(`SELECT source_row, company_fit, company_fit_reason FROM leads WHERE campaign_id=$1 ORDER BY source_row`, [baseline.id]);
      const indexedOutcomes = await pool.query(`SELECT source_row, company_fit, company_fit_reason FROM leads WHERE campaign_id=$1 ORDER BY source_row`, [indexed.id]);
      assert.deepEqual(indexedOutcomes.rows, outcomes.rows);
      t.diagnostic(JSON.stringify({ size, beforeWorker, afterWorker, beforePlans, afterPlans }));
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      t.mock.restoreAll();
    }
    // Earlier pending rows remain eligible on retries. Review, dropped, completed,
    // and other-campaign rows must not enter the selected batch.
    await db.insert(schema.leads).values([
      { campaignId: other.id, sourceRow: 1, rawData: {}, companyFit: "fit", readinessStatus: "ready" },
      { campaignId: other.id, sourceRow: 2, rawData: {}, companyFit: "no_fit", readinessStatus: "ready" },
      { campaignId: other.id, sourceRow: 3, rawData: {}, readinessStatus: "needs_review" },
      { campaignId: other.id, sourceRow: 4, rawData: {}, readinessStatus: "ready", dropReason: "duplicate_email" },
      { campaignId: other.id, sourceRow: 5, rawData: {}, readinessStatus: "ready" },
      { campaignId: other.id, sourceRow: 6, rawData: {}, readinessStatus: "ready" },
    ]);
    const eligible = await selectBatch(other.id);
    const eligibleRows = await pool.query("SELECT id, source_row FROM leads WHERE campaign_id=$1 AND source_row IN (5,6) ORDER BY source_row", [other.id]);
    assert.deepEqual(eligible.map(({ id }) => id), eligibleRows.rows.map(({ id }) => id));
    await db.update(schema.leads).set({ companyFit: "fit" }).where(eq(schema.leads.id, eligible[0].id));
    assert.deepEqual((await selectBatch(other.id)).map(({ id }) => id), [eligible[1].id]);
    await db.update(schema.leads).set({ companyFit: "pending" }).where(eq(schema.leads.id, eligible[0].id));
    assert.deepEqual((await selectBatch(other.id)).map(({ id }) => id), eligible.map(({ id }) => id));
  } finally {
    await pool?.end();
    if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
    await rm(temporary, { recursive: true, force: true });
  }
});
