import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { ImportWorker } from "../src/worker.js";
import * as schema from "../src/db/schema.js";
import { providerRetryDue } from "../src/provider-retry.js";
import { ProviderAuthenticationError, ProviderRateLimitError } from "../src/llm-request.js";

afterEach(() => mock.restoreAll());

function fixture(error: Error, status = "running") {
  const state = {
    job: { status, counts: { companyFit: 7, companyNoFit: 13 } as Record<string, number>, lastCompletedRow: 20, errorMessage: null as string | null },
    campaign: { status: "processing", counts: { imported: 30, companyFit: 7, companyNoFit: 13 } },
  };
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
    select: () => ({ from: () => ({ where: () => ({ for: async () => [state.job] }) }) }),
    update: (table: unknown) => ({ set: (patch: object) => ({ where: () => {
      Object.assign(table === schema.processingJobs ? state.job : state.campaign, patch);
      return { returning: async () => [{ id: "local-job" }], then: (resolve: (value: unknown[]) => void) => resolve([]) };
    } }) }),
  }) };
  const worker = new ImportWorker(db as unknown as ConstructorParameters<typeof ImportWorker>[0]);
  Object.assign(worker, { run: async () => { throw error; } });
  const execute = () => (worker as unknown as { execute: (job: object) => Promise<void> })
    .execute({ id: "local-job", campaignId: "local-campaign", counts: {} });
  return { state, execute };
}

test("quota deferral persists the reset time and latest saved progress, not stale request counters", async () => {
  const error = new ProviderRateLimitError("Company-fit", 600_000);
  const f = fixture(error);
  await f.execute();
  assert.equal(f.state.job.status, "queued");
  assert.equal(f.state.job.lastCompletedRow, 20);
  assert.deepEqual(f.state.job.counts, { companyFit: 7, companyNoFit: 13, providerRetryAtMs: error.retryAt });
  assert.equal(f.state.campaign.status, "queued");
  assert.deepEqual(f.state.campaign.counts, { imported: 30, companyFit: 7, companyNoFit: 13 });
});

test("auth failures stop instead of being automatically rescheduled", async () => {
  mock.method(console, "error", () => {});
  const f = fixture(new ProviderAuthenticationError("Company-fit", 401));
  await f.execute();
  assert.equal(f.state.job.status, "failed");
  assert.equal(f.state.job.counts.providerRetryAtMs, undefined);
  assert.equal(f.state.job.lastCompletedRow, 20);
  assert.match(f.state.job.errorMessage!, /model permissions/);
});

test("quota errors cannot requeue a job that was paused while the provider responded", async () => {
  const f = fixture(new ProviderRateLimitError("Title-fit", 600_000), "paused");
  await f.execute();
  assert.equal(f.state.job.status, "paused");
  assert.equal(f.state.job.counts.providerRetryAtMs, undefined);
});

test("queue eligibility checks the durable reset time in the database", () => {
  const query = new PgDialect().sqlToQuery(providerRetryDue(schema.processingJobs.counts, 123_456));
  assert.match(query.sql, /jsonb_typeof/);
  assert.match(query.sql, /providerRetryAtMs/);
  assert.match(query.sql, /::numeric ELSE 0 END <= \$1/);
  assert.deepEqual(query.params, [123_456]);
});
