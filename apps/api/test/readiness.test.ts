import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { Parser } from "csv-parse";
import { createReadStream } from "node:fs";
import {
  assessReadiness, suggestMapping, suggestRequirements, parseReadinessConfig,
  emptyReadinessSummary, addToSummary, companyDomain, criteriaInstructions,
} from "../src/readiness.js";
import { emailDomainMatchesCompany } from "../src/post-fit.js";

const headers = ["Company", "Company Website", "Employee Count", "Industry", "Company Country", "Headline", "City", "Final Company Fit", "Company Fit Reason"];
const config = () => parseReadinessConfig({ mapping: suggestMapping(headers), ...suggestRequirements("US plumbing companies with 5-500 employees") }, headers);

test("suggestions normalize headers, avoid ambiguous personal fields, and never map verdicts", () => {
  const mapping = suggestMapping(["first_name", "company_name", "Employee_Count", "City", "State", "Headline", "Final Company Fit", "Enrichment Summary"]);
  assert.equal(mapping.company, "company_name");
  assert.equal(mapping.employeeCount, "Employee_Count");
  assert.equal(mapping.domain, null);
  assert.equal(mapping.location, null);
  assert.equal(mapping.description, null);
});

test("explicit criteria require evidence even if corresponding required fields were unchecked", () => {
  const suggested = config();
  const confirmed = parseReadinessConfig({ ...suggested, required: [] }, headers);
  assert.deepEqual(new Set(confirmed.required), new Set(["industry", "country", "employeeCount"]));
  assert.equal(confirmed.criteria.employeeMin, 5);
  assert.equal(confirmed.criteria.employeeMax, 500);
  assert.match(criteriaInstructions(confirmed), /plumbing/);
});

test("missing evidence is held for review without producing a company-fit decision", () => {
  const result = assessReadiness({ Company: "Acme", "Employee Count": "50" }, config());
  assert.equal(result.status, "needs_review");
  assert.deepEqual(new Set(result.missingFields), new Set(["industry", "country"]));
  assert.equal(Object.hasOwn(result, "decision"), false);
});

test("readiness only establishes evidence availability, not matching or rejecting the ICP", () => {
  const result = assessReadiness({ Company: "Acme", "Employee Count": "50", Industry: "Software", "Company Country": "UK" }, config());
  assert.equal(result.status, "ready");
  assert.deepEqual(result.missingFields, []);
  assert.equal(result.facts.domain, null);
});

test("a company identity is mandatory even when no other evidence is required", () => {
  const c = parseReadinessConfig({ mapping: suggestMapping(headers), required: [], criteria: { industries: [], countries: [], employeeMin: null, employeeMax: null } }, headers);
  const result = assessReadiness({ "Employee Count": "50" }, c);
  assert.equal(result.status, "needs_review");
  assert.ok(result.missingFields.includes("company_identity"));
  const domainOnly = assessReadiness({ "Company Website": "https://www.acme.com/about" }, c);
  assert.equal(domainOnly.status, "ready");
  assert.equal(domainOnly.facts.domain, "acme.com");
});

test("unknown placeholders, invalid counts, and malformed websites are not evidence", () => {
  const result = assessReadiness({ Company: "N/A", "Company Website": "not a domain", "Employee Count": "unknown", Industry: "-", "Company Country": "none" }, config());
  assert.equal(result.facts.company, null);
  assert.equal(result.facts.employeeCount, null);
  assert.equal(result.status, "needs_review");
  assert.equal(companyDomain("employee@acme.com"), null);
  assert.equal(companyDomain("https://username:password@acme.com"), null);
  assert.equal(companyDomain("javascript:alert(1)"), null);
  assert.equal(companyDomain("co.uk"), null);
  assert.equal(assessReadiness({ "Employee Count": "500-5" }, config()).facts.employeeCount, null);
  assert.equal(companyDomain("www.Acme.COM."), "acme.com");
});

test("API validation rejects unknown columns, previous verdicts, bad bounds and invalid required fields", () => {
  const c = config();
  assert.throws(() => parseReadinessConfig({ ...c, mapping: { ...c.mapping, industry: "made up" } }, headers), /Unknown source/);
  assert.throws(() => parseReadinessConfig({ ...c, mapping: { ...c.mapping, industry: "Final Company Fit" } }, headers), /cannot be used/);
  assert.throws(() => parseReadinessConfig({ ...c, required: ["email"] }, headers), /Required fields/);
  assert.throws(() => parseReadinessConfig({ ...c, criteria: { ...c.criteria, employeeMin: 1000, employeeMax: 1 } }, headers), /Minimum/);
  assert.throws(() => parseReadinessConfig({ ...c, criteria: { ...c.criteria, employeeMin: -1 } }, headers), /nonnegative/);
});

test("coverage counts available fields and missing identities independently", () => {
  const summary = emptyReadinessSummary();
  addToSummary(summary, assessReadiness({ Company: "Acme", "Employee Count": "10-50" }, config()));
  addToSummary(summary, assessReadiness({}, config()));
  assert.equal(summary.total, 2);
  assert.equal(summary.ready, 0);
  assert.equal(summary.review, 2);
  assert.equal(summary.missingIdentity, 1);
  assert.equal(summary.coverage.company, 1);
  assert.equal(summary.missing.industry, 2);
});

test("absent domain never counts as a successful ownership check", () => {
  assert.equal(emailDomainMatchesCompany("unrelated.com", null), false);
  assert.equal(emailDomainMatchesCompany("acme.com", "acme.com"), true);
  assert.equal(emailDomainMatchesCompany("acme.io", "acme.com"), true);
  assert.equal(emailDomainMatchesCompany("otherco.com", "acme.com"), false);
});

test("real CSV readiness profile holds unsupported ICP requirements without model calls", { skip: !process.env.READINESS_TEST_CSV }, async () => {
  const stream = createReadStream(process.env.READINESS_TEST_CSV!);
  let c: ReturnType<typeof config>;
  const summary = emptyReadinessSummary();
  const seen = new Set<string>();
  const parser = stream.pipe(new Parser({ bom: true, columns: (names: string[]) => {
    const trimmed = names.map((name) => name.trim());
    c = parseReadinessConfig({ mapping: suggestMapping(trimmed), ...suggestRequirements("US plumbing companies with 5-500 employees") }, trimmed);
    return trimmed;
  }, skip_empty_lines: true }));
  for await (const raw of parser as AsyncIterable<Record<string, string>>) {
    const email = raw.email?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) continue;
    seen.add(email);
    addToSummary(summary, assessReadiness(raw, c!));
  }
  assert.equal(summary.total, 35788);
  assert.equal(summary.ready, 0);
  assert.equal(summary.review, 35788);
  assert.equal(summary.coverage.domain, 0);
  assert.equal(summary.coverage.industry, 0);
  assert.equal(summary.coverage.country, 0);
});

// Same CSV parser used by import; multiline quoted fields remain usable evidence.
test("mapping works for quoted multiline company descriptions", async () => {
  const parser = Readable.from(['Company,Company Description\nAcme,"Plumbing\\nServices"\n'.replace('\\n', '\n')]).pipe(new Parser({ columns: true }));
  for await (const row of parser) {
    const c = parseReadinessConfig({ mapping: suggestMapping(Object.keys(row)), required: ["description"], criteria: { industries: [], countries: [], employeeMin: null, employeeMax: null } }, Object.keys(row));
    assert.equal(assessReadiness(row, c).status, "ready");
  }
});
