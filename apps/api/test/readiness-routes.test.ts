import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import * as schema from "../src/db/schema.js";
import { registerReadinessRoutes } from "../src/readiness-routes.js";
import { suggestMapping } from "../src/readiness.js";

type Job = { status: string; stage: string; counts: Record<string, number> };
function fixture(jobs: Job[], confirmed = false) {
  const headers = ["Company", "Industry", "Company Country", "Employee Count"];
  const draft = { mapping: suggestMapping(headers), required: [], criteria: { industries: ["Plumbing"], countries: ["US"], employeeMin: 5, employeeMax: 500 } };
  const campaign = { id: "campaign", icpText: "US plumbing companies, 5-500 employees", counts: { imported: 3, remainingAfterPreprocessing: 3 }, readinessConfig: confirmed ? draft : null, readinessSummary: null };
  let writes = 0;
  const db = {
    select: (projection?: object) => ({ from: (table: unknown) => {
      const rows = table === schema.campaigns ? [campaign] : table === schema.processingJobs ? jobs : projection && Object.hasOwn(projection, "count") ? [{ count: 3 }] : [{ rawData: Object.fromEntries(headers.map((header) => [header, ""])) }];
      const chain = { where: () => chain, orderBy: () => chain, for: async () => rows, limit: async () => rows.slice(0, 1), then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(rows).then(resolve) };
      return chain;
    } }),
    update: () => ({ set: (patch: object) => ({ where: async () => { writes += 1; Object.assign(campaign, patch); } }) }),
    insert: () => ({ values: (value: object) => ({ returning: async () => { writes += 1; return [{ id: "readiness-job", ...value }]; } }) }),
    transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(db),
  };
  const app = new Hono();
  registerReadinessRoutes(app, db as unknown as Parameters<typeof registerReadinessRoutes>[1]);
  return { app, draft, campaign, writes: () => writes };
}
const imported = { status: "completed", stage: "completed", counts: { imported: 3 } };

test("confirming evidence queues a bounded scan with validated criteria and no model request", async (t) => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("No provider call expected"); });
  const f = fixture([imported]);
  const response = await f.app.request('/api/campaigns/campaign/readiness', { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f.draft) });
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.equal(result.job.stage, "data_readiness");
  assert.equal(result.job.totalRows, 3);
  assert.equal(result.job.batchSize, 500);
  assert.deepEqual(new Set(f.campaign.readinessConfig?.required), new Set(["industry", "country", "employeeCount"]));
});

test("active or paused jobs prevent readiness changes", async () => {
  const f = fixture([imported, { status: "paused", stage: "data_readiness", counts: {} }]);
  const response = await f.app.request('/api/campaigns/campaign/readiness', { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f.draft) });
  assert.equal(response.status, 409);
  assert.equal(f.writes(), 0);
});

test("confirmed evidence cannot change after scoring starts", async () => {
  const f = fixture([imported, { status: "failed", stage: "company_fit", counts: {} }], true);
  const response = await f.app.request('/api/campaigns/campaign/readiness', { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f.draft) });
  assert.equal(response.status, 409);
  assert.equal(f.writes(), 0);
});

test("bad source mappings fail before campaign writes", async () => {
  const f = fixture([imported]);
  const response = await f.app.request('/api/campaigns/campaign/readiness', { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f.draft, mapping: { ...f.draft.mapping, industry: "Final Company Fit" } }) });
  assert.equal(response.status, 400);
  assert.equal(f.writes(), 0);
});
