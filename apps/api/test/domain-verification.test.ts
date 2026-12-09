import assert from "node:assert/strict";
import { test } from "node:test";
import { isOutreachReady, validatedCompanyDomain, verifyCompanyDomain } from "../src/domain-verification.js";
import { emailDomainMatchesCompany, isPersonalEmailProvider } from "../src/post-fit.js";

for (const value of [null, undefined, "", "   "]) {
  test(`missing company domain ${JSON.stringify(value)} is unverified`, () => {
    assert.deepEqual(verifyCompanyDomain("acme.com", value), { status: "unverified", reason: "missing_company_domain" });
    assert.equal(emailDomainMatchesCompany("acme.com", value ?? null), false);
  });
}
for (const value of ["not a domain", "localhost", "127.0.0.1", "ftp://acme.com", "https://user:pass@acme.com", "person@acme.com", "-bad.com", "https://acme.com\\@evil.com", "co.uk"]) {
  test(`invalid company website ${value} cannot pass`, () => {
    assert.equal(validatedCompanyDomain(value), null);
    assert.deepEqual(verifyCompanyDomain("acme.com", value), { status: "unverified", reason: "invalid_company_domain" });
  });
}
test("company website URLs normalize case, paths, WWW and terminal dots", () => {
  assert.equal(validatedCompanyDomain("https://WWW.Acme.COM./about"), "acme.com");
  assert.equal(verifyCompanyDomain("ACME.com", "https://www.acme.com/about").status, "matched");
});
test("assignment domain variations and company subdomains are supported", () => {
  for (const [email, company] of [["acme.io", "acme.com"], ["mail.acme.com", "acme.com"], ["acme.co.uk", "acme.com"]]) {
    assert.equal(verifyCompanyDomain(email, company).status, "matched");
  }
  assert.equal(verifyCompanyDomain("otherco.com", "acme.com").status, "mismatch");
});
test("an invalid or absent email domain is unverifiable, never a match", () => {
  assert.deepEqual(verifyCompanyDomain(null, "acme.com"), { status: "unverified", reason: "invalid_email_domain" });
});
test("personal email exception only applies to the same company domain", () => {
  assert.equal(isPersonalEmailProvider("gmail.com", "gmail.com"), false);
  assert.equal(verifyCompanyDomain("gmail.com", "gmail.com").status, "matched");
  assert.equal(isPersonalEmailProvider("gmail.com", null), true);
  assert.equal(isPersonalEmailProvider("gmail.com", "acme.com"), true);
});
test("qualified export eligibility requires verified evidence and both fit decisions", () => {
  const ready = { companyFit: "fit", titleFit: "fit", postFitChecked: true, domainCheckStatus: "matched", dropReason: null };
  assert.equal(isOutreachReady(ready), true);
  for (const patch of [{ domainCheckStatus: "unverified" }, { domainCheckStatus: "mismatch" }, { companyFit: "no_fit" }, { titleFit: "pending" }, { postFitChecked: false }, { dropReason: "personal_email" }]) {
    assert.equal(isOutreachReady({ ...ready, ...patch }), false);
  }
});
