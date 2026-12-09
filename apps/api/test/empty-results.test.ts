import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { ImportWorker } from "../src/worker.js";
import * as schema from "../src/db/schema.js";
import { suggestMapping } from "../src/readiness.js";
import { readCsvHeaders } from "../src/empty-results.js";

const originalKey = process.env.LLM_API_KEY;
const originalModel = process.env.LLM_MODEL;
beforeEach(() => {
  process.env.LLM_API_KEY = "local-test-only";
  process.env.LLM_MODEL = "local-test-only";
});
afterEach(() => {
  if (originalKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = originalKey;
  if (originalModel === undefined) delete process.env.LLM_MODEL;
  else process.env.LLM_MODEL = originalModel;
});

function fixture(stage: "company_fit" | "title_fit", fit: number, status = "running", failRead = false) {
  const fitKey = stage === "company_fit" ? "companyFit" : "titleFit";
  const noFitKey = stage === "company_fit" ? "companyNoFit" : "titleNoFit";
  const state = {
    job: { status, stage: stage as string, counts: { [fitKey]: fit, [noFitKey]: 3 } as Record<string, number> },
    campaign: { status: "processing", counts: { imported: 10, [fitKey]: fit, [noFitKey]: 3 } as Record<string, number> },
  };
  function query(rows: object[]) {
    return {
      where: () => query(rows),
      limit: async () => rows,
      for: async () => rows,
      then: (resolve: (value: object[]) => unknown) => Promise.resolve(rows).then(resolve),
    };
  }
  const tx = {
    select: () => ({ from: (table: unknown) => query(table === schema.processingJobs
      ? [state.job] : table === schema.campaigns ? [state.campaign] : [{ fit, noFit: 3 }]) }),
    update: (table: unknown) => ({ set: (patch: object) => ({ where: async () => {
      Object.assign(table === schema.processingJobs ? state.job : state.campaign, patch);
    } }) }),
  };
  const db = {
    select: () => ({ from: (table: unknown) => {
      if (table === schema.leads && failRead) throw new Error("Database read failed");
      if (table === schema.leads) return { where: () => ({ orderBy: () => ({ limit: async () => [] }) }) };
      return query(table === schema.processingJobs ? [state.job] : [{ companyFitPrompt: "Test ICP", titleFitPrompt: "Test roles", readinessConfig: { mapping: suggestMapping([]), required: [], criteria: { industries: [], countries: [], employeeMin: null, employeeMax: null } } }]);
    } }),
    transaction: async (run: (value: unknown) => Promise<void>) => run(tx),
  };
  const worker = new ImportWorker(db as unknown as ConstructorParameters<typeof ImportWorker>[0]);
  const methods = worker as unknown as {
    processCompanyFit: (job: object) => Promise<void>;
    processTitleFit: (job: object) => Promise<void>;
  };
  return { state, stop: () => worker.stop(), run: () => stage === "company_fit"
    ? methods.processCompanyFit({ id: "job", campaignId: "campaign", batchSize: 10 })
    : methods.processTitleFit({ id: "job", campaignId: "campaign", batchSize: 40 }) };
}

for (const stage of ["company_fit", "title_fit"] as const) {
  test(`${stage}: finished zero-match work completes the final list without model calls`, async (t) => {
    t.mock.method(globalThis, "fetch", () => { throw new Error("No model request expected"); });
    const f = fixture(stage, 0);
    await f.run();
    assert.equal(f.state.job.status, "completed");
    assert.equal(f.state.campaign.status, "completed");
    assert.equal(f.state.job.counts.qualified, 0);
    assert.equal(f.state.campaign.counts.qualified, 0);
    assert.equal(f.state.campaign.counts.imported, 10);
    assert.equal(f.state.job.counts[stage === "company_fit" ? "companyNoFit" : "titleNoFit"], 3);
    if (stage === "company_fit") assert.equal(f.state.campaign.counts.titleFit, 0);
  });

  test(`${stage}: positive matches still require later stages`, async () => {
    const f = fixture(stage, 2);
    await f.run();
    assert.equal(f.state.job.status, "completed");
    assert.equal(Object.hasOwn(f.state.job.counts, "qualified"), false);
    assert.equal(Object.hasOwn(f.state.campaign.counts, "qualified"), false);
  });

  test(`${stage}: paused or interrupted work is not finalized as an empty result`, async () => {
    const paused = fixture(stage, 0, "paused");
    await paused.run();
    assert.equal(paused.state.job.status, "paused");
    assert.equal(Object.hasOwn(paused.state.job.counts, "qualified"), false);
    const stopped = fixture(stage, 0);
    stopped.stop();
    await stopped.run();
    assert.equal(stopped.state.job.status, "running");
    assert.equal(Object.hasOwn(stopped.state.job.counts, "qualified"), false);
    const interrupted = fixture(stage, 0, "running", true);
    await assert.rejects(interrupted.run(), /Database read failed/);
    assert.equal(Object.hasOwn(interrupted.state.job.counts, "qualified"), false);
  });
}

test("empty exports can recover trimmed, quoted source headers without parsing malformed data", async () => {
  const stream = Readable.from(['\uFEFFfirst_name,"company, legal name", email\r\nmalformed,extra,cells,here\r\n']);
  assert.deepEqual(await readCsvHeaders(stream), ["first_name", "company, legal name", "email"]);
  assert.equal(stream.destroyed, true);
});

test("source header read failures propagate and close the stream", async () => {
  const stream = Readable.from(['"unclosed header']);
  await assert.rejects(readCsvHeaders(stream));
  assert.equal(stream.destroyed, true);
});

test("source stream failures propagate instead of hanging the export", async () => {
  const stream = new Readable({ read() { this.destroy(new Error("Source unavailable")); } });
  await assert.rejects(readCsvHeaders(stream), /Source unavailable/);
  assert.equal(stream.destroyed, true);
});
