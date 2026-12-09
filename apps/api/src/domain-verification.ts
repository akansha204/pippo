/** Domain equality is a data check, not proof of mailbox delivery or DNS ownership. */
export type DomainCheckStatus = "unverified" | "matched" | "mismatch";
export type DomainCheckReason = "missing_company_domain" | "invalid_company_domain" | "invalid_email_domain" | "different_company_domain" | null;
export type DomainVerification = { status: DomainCheckStatus; reason: DomainCheckReason };

// Preserve the assignment's same-brand/different-TLD policy, including common multipart suffixes.
const multipartSuffixes = new Set([
  "co.uk", "org.uk", "ac.uk", "com.au", "net.au", "org.au", "co.nz", "co.in", "firm.in",
  "net.in", "org.in", "com.sg", "com.my", "com.br", "com.mx", "co.jp", "co.kr", "com.hk",
]);

export function validatedCompanyDomain(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const input = value.trim();
  if (/\s|@|\\/.test(input)) return null;
  try {
    const url = new URL(input.includes("://") ? input : `https://${input}`);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    const domain = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return null;
    if (multipartSuffixes.has(domain)) return null;
    return domain;
  } catch { return null; }
}

function brandLabel(domain: string) {
  const labels = domain.split(".");
  return multipartSuffixes.has(labels.slice(-2).join(".")) ? labels.at(-3) : labels.at(-2);
}

export function verifyCompanyDomain(emailDomain: string | null | undefined, companyDomain: string | null | undefined): DomainVerification {
  if (!companyDomain?.trim()) return { status: "unverified", reason: "missing_company_domain" };
  const company = validatedCompanyDomain(companyDomain);
  if (!company) return { status: "unverified", reason: "invalid_company_domain" };
  const email = validatedCompanyDomain(emailDomain);
  if (!email) return { status: "unverified", reason: "invalid_email_domain" };
  return email === company || brandLabel(email) === brandLabel(company)
    ? { status: "matched", reason: null }
    : { status: "mismatch", reason: "different_company_domain" };
}

export function isOutreachReady(lead: {
  companyFit: string; titleFit: string; postFitChecked: boolean; domainCheckStatus: string; dropReason: string | null;
}) {
  return lead.companyFit === "fit" && lead.titleFit === "fit" && lead.postFitChecked
    && lead.domainCheckStatus === "matched" && lead.dropReason === null;
}
