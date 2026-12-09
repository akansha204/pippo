import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { ImportWorker } from "../src/worker.js";
import * as schema from "../src/db/schema.js";
import type { FitDecision } from "../src/fit-results.js";

// Transaction double checks worker progress/replay/rollback without external services.
function fixture(stage: "company_fit" | "title_fit", status = "running") {
  const fitKey = stage === "company_fit" ? "companyFit" : "titleFit";
  const noFitKey = stage === "company_fit" ? "companyNoFit" : "titleNoFit";
  let state = { job: { status, counts: { [fitKey]: 2, [noFitKey]: 3 }, lastCompletedRow: 5 },
    campaign: { counts: { imported: 20, [fitKey]: 7, [noFitKey]: 3 } }, leadApplied: false };
  let failCampaignUpdate = false;
  const statements: string[] = [];
  const db = { transaction: async (run: (tx: unknown) => Promise<boolean>) => {
    const before = structuredClone(state);
    const tx = {
      select: () => ({ from: (table: unknown) => ({ where: () => ({ for: async () =>
        [table === schema.processingJobs ? state.job : state.campaign] }) }) }),
      execute: async (query: SQL) => {
        statements.push(new PgDialect().sqlToQuery(query).sql);
        if (state.leadApplied) return { rows: [] };
        state.leadApplied = true;
        return { rows: [{ decision: "fit" }] };
      },
      update: (table: unknown) => ({ set: (patch: object) => ({ where: async () => {
        if (table === schema.campaigns && failCampaignUpdate) throw new Error("Campaign update failed");
        Object.assign(table === schema.processingJobs ? state.job : state.campaign, patch);
      } }) }),
    };
    try { return await run(tx); } catch (error) { state = before; throw error; }
  } };
  const worker = new ImportWorker(db as unknown as ConstructorParameters<typeof ImportWorker>[0]);
  const save = (worker as unknown as { saveFitDecisions: (
    job: { id: string; campaignId: string }, stage: string, decisions: FitDecision[],
  ) => Promise<boolean> }).saveFitDecisions.bind(worker);
  return { state: () => state, statements, fail: () => { failCampaignUpdate = true; },
    save: () => save({ id: "00000000-0000-0000-0000-000000000001", campaignId: "00000000-0000-0000-0000-000000000002" }, stage,
      [{ id: "00000000-0000-0000-0000-000000000003", decision: "fit", reason: "Evidence" }]) };
}

for (const stage of ["company_fit", "title_fit"] as const) {
  test(`${stage} counts newly saved rows once, including on replay`, async () => {
    const f = fixture(stage);
    assert.equal(await f.save(), true);
    const first = structuredClone(f.state());
    assert.equal(first.job.lastCompletedRow, 6);
    assert.equal(first.job.counts[stage === "company_fit" ? "companyFit" : "titleFit"], 3);
    assert.equal(first.campaign.counts[stage === "company_fit" ? "companyFit" : "titleFit"], 8);
    assert.equal(await f.save(), true);
    assert.deepEqual(f.state().job.counts, first.job.counts);
    assert.equal(f.state().job.lastCompletedRow, 6);
    assert.match(f.statements[0], /lead\.campaign_id = \$\d+::uuid/);
    assert.match(f.statements[0], new RegExp(`lead\\.${stage} = 'pending'`));
  });
}

test("paused jobs reject partial saves", async () => {
  const f = fixture("company_fit", "paused");
  assert.equal(await f.save(), false);
  assert.equal(f.statements.length, 0);
  assert.equal(f.state().job.lastCompletedRow, 5);
});

test("transaction failure propagates and rolls back progress", async () => {
  const f = fixture("company_fit");
  const before = structuredClone(f.state());
  f.fail();
  await assert.rejects(f.save(), /Campaign update failed/);
  assert.deepEqual(f.state(), before);
});
