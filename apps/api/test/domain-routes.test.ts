import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { registerDomainRoutes } from "../src/domain-routes.js";
import * as schema from "../src/db/schema.js";

const campaignId = "11111111-1111-4111-8111-111111111111", leadId = "22222222-2222-4222-8222-222222222222";
function fixture(active = false) {
  const lead = { id: leadId, campaignId, companyDomain: null as string | null, companyFit: "fit", titleFit: "fit", email: "person@acme.com", postFitChecked: true,
    domainCheckStatus: "unverified", domainCheckReason: "missing_company_domain", dropReason: null as string | null, companyEvidence: null };
  const campaign = { id: campaignId, counts: { imported: 1, qualified: 0 }, updatedAt: new Date() };
  const tx = {
    select: (fields?: object) => ({ from: (table: unknown) => {
      const rows = table === schema.campaigns ? [campaign] : table === schema.processingJobs ? active ? [{ id: "job" }] : []
        : fields ? [{ qualified: lead.domainCheckStatus === "matched" && !lead.dropReason ? 1 : 0,
          domainUnverified: lead.domainCheckStatus === "unverified" && !lead.dropReason ? 1 : 0,
          domainMismatchDropped: lead.dropReason === "domain_mismatch" ? 1 : 0, personalEmailDropped: lead.dropReason === "personal_email" ? 1 : 0 }] : [lead];
      return { where: () => ({ for: async () => rows, limit: async () => rows, then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve) }) };
    } }),
    update: (table: unknown) => ({ set: (patch: object) => ({ where: () => {
      Object.assign(table === schema.leads ? lead : campaign, patch);
      return { returning: async () => [lead], then: (resolve: (value: unknown) => unknown) => Promise.resolve([]).then(resolve) };
    } }) }),
  };
  const app = new Hono();
  registerDomainRoutes(app, { transaction: async (fn: (value: unknown) => unknown) => fn(tx) } as unknown as Parameters<typeof registerDomainRoutes>[1]);
  const request = (domain: string, confirmedCompany = true) => app.request(`/api/campaigns/${campaignId}/leads/${leadId}/company-domain`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ companyDomain: domain, confirmedCompany }) });
  return { lead, campaign, request };
}
test("API correction rechecks evidence, records its source, updates totals and preserves fit decisions", async () => {
  const f = fixture(); const response = await f.request("https://www.acme.com/about");
  assert.equal(response.status, 200);
  assert.equal(f.lead.domainCheckStatus, "matched");
  assert.equal(f.lead.companyDomain, "acme.com");
  assert.equal((f.lead as unknown as { companyDomainSource: string }).companyDomainSource, "user_provided");
  assert.equal(f.campaign.counts.qualified, 1);
  assert.equal((f.lead as unknown as { rawData: Record<string, string> }).rawData.company_domain, "acme.com");
  assert.equal(f.lead.companyFit, "fit"); assert.equal(f.lead.titleFit, "fit");
});
test("a supplied website that does not match the email remains excluded", async () => {
  const f = fixture(); assert.equal((await f.request("otherco.com")).status, 200);
  assert.equal(f.lead.dropReason, "domain_mismatch"); assert.equal(f.campaign.counts.qualified, 0);
});
test("invalid input, missing confirmation and active jobs cannot change evidence", async () => {
  const f = fixture(); assert.equal((await f.request("bad domain")).status, 400);
  assert.equal((await f.request("acme.com", false)).status, 400); assert.equal(f.lead.companyDomain, null);
  const busy = fixture(true); assert.equal((await busy.request("acme.com")).status, 409); assert.equal(busy.lead.companyDomain, null);
});
