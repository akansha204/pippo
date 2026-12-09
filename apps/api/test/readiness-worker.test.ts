import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { ImportWorker } from "../src/worker.js";
import * as schema from "../src/db/schema.js";
import { emptyReadinessSummary, suggestMapping, type ReadinessSummary } from "../src/readiness.js";

function fixture(status: string, size: number, interrupted = false) {
  let offset = 0;
  const executed: string[] = [];
  const campaign: { readinessConfig: object; readinessSummary: ReadinessSummary | null; counts: object; status?: string } = {
    readinessConfig: { mapping: suggestMapping(["Company", "Industry"]), required: ["industry"], criteria: { industries: [], countries: [], employeeMin: null, employeeMax: null } },
    readinessSummary: interrupted ? { ...emptyReadinessSummary(), total: 500, ready: 500, coverage: { ...emptyReadinessSummary().coverage, company: 500, industry: 500 } } : null,
    counts: {},
  };
  const job = { id: "00000000-0000-0000-0000-000000000001", campaignId: "00000000-0000-0000-0000-000000000002", status, lastCompletedRow: interrupted ? 500 : 0, counts: {} };
  const rows = Array.from({ length: size }, (_, index) => ({ id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`, sourceRow: (interrupted ? 500 : 0) + index + 1,
    rawData: index % 2 ? { Company: "Acme" } : { Company: "Acme", Industry: "Plumbing" } }));
  const db = {
    select: () => ({ from: (table: unknown) => ({ where: () => ({
      limit: async () => [campaign],
      orderBy: () => ({ limit: async () => { const batch = rows.slice(offset, offset + 500); offset += batch.length; return batch; } }),
      for: async () => table === schema.processingJobs ? [job] : [campaign],
    }) }) }),
    transaction: async (run: (tx: unknown) => Promise<boolean>) => run({
      select: () => ({ from: () => ({ where: () => ({ for: async () => [job] }) }) }),
      execute: async (statement: SQL) => { executed.push(new PgDialect().sqlToQuery(statement).sql); },
      update: (table: unknown) => ({ set: (patch: object) => ({ where: async () => { Object.assign(table === schema.processingJobs ? job : campaign, patch); } }) }),
    }),
  };
  const worker = new ImportWorker(db as unknown as ConstructorParameters<typeof ImportWorker>[0]);
  return { job, campaign, executed, run: () => (worker as unknown as { processDataReadiness: (job: object) => Promise<void> }).processDataReadiness(job) };
}

test("readiness processes bounded batches and checkpoints coverage with the source-row cursor", async (t) => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("Readiness must not make model requests"); });
  const f = fixture("running", 501);
  await f.run();
  assert.equal(f.executed.length, 2);
  assert.equal(f.job.status, "completed");
  assert.equal(f.job.lastCompletedRow, 501);
  assert.equal(f.campaign.readinessSummary?.total, 501);
  assert.equal(f.campaign.readinessSummary?.ready, 251);
  assert.equal(f.campaign.readinessSummary?.review, 250);
  assert.equal(f.campaign.readinessSummary?.complete, true);
  assert.match(f.executed[0], /lead\.company_fit = 'pending'/);
  assert.doesNotMatch(f.executed[0], /SET company_fit\s*=/);
});

test("paused readiness jobs cannot write evidence or counters", async () => {
  const f = fixture("paused", 10);
  await f.run();
  assert.equal(f.executed.length, 0);
  assert.equal(f.campaign.readinessSummary, null);
});

test("resumed readiness combines the saved summary with only the remaining rows", async () => {
  const f = fixture("running", 3, true);
  await f.run();
  assert.equal(f.campaign.readinessSummary?.total, 503);
  assert.equal(f.campaign.readinessSummary?.ready, 502);
  assert.equal(f.campaign.readinessSummary?.review, 1);
  assert.equal(f.job.lastCompletedRow, 503);
});
