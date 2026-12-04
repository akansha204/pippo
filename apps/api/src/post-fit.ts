const personalEmailProviders = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com", "outlook.com",
  "live.com", "msn.com", "icloud.com", "me.com", "aol.com", "protonmail.com", "proton.me",
]);

const companySuffixes = [
  /(?:,\s*|\s+)private\s+limited\.?$/i,
  /(?:,\s*|\s+)limited\s+liability\s+company\.?$/i,
  /(?:,\s*|\s+)company\s+limited\.?$/i,
  /(?:,\s*|\s+)co\.?[,]?\s+ltd\.?$/i,
  /(?:,\s*|\s+)pte\.?\s+ltd\.?$/i,
  /(?:,\s*|\s+)pty\.?\s+ltd\.?$/i,
  /(?:,\s*|\s+)incorporated\.?$/i,
  /(?:,\s*|\s+)corporation\.?$/i,
  /(?:,\s*|\s+)limited\.?$/i,
  /(?:,\s*|\s+)inc\.?$/i,
  /(?:,\s*|\s+)llc\.?$/i,
  /(?:,\s*|\s+)llp\.?$/i,
  /(?:,\s*|\s+)l\.p\.?$/i,
  /(?:,\s*|\s+)plc\.?$/i,
  /(?:,\s*|\s+)gmbh\.?$/i,
  /(?:,\s*|\s+)sarl\.?$/i,
  /(?:,\s*|\s+)bv\.?$/i,
  /(?:,\s*|\s+)ag\.?$/i,
  /(?:,\s*|\s+)sa\.?$/i,
];

const multiPartPublicSuffixes = new Set([
  "co.uk", "org.uk", "ac.uk", "com.au", "net.au", "org.au", "co.nz", "co.in", "firm.in",
  "net.in", "org.in", "com.sg", "com.my", "com.br", "com.mx", "co.jp", "co.kr", "com.hk",
]);

export function normalizeDomain(value: string | null | undefined) {
  if (!value?.trim()) return null;
  const input = value.trim().toLowerCase();
  try {
    const hostname = new URL(input.includes("://") ? input : `https://${input}`).hostname;
    return hostname.replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    return input.replace(/^www\./, "").replace(/\.$/, "").split("/")[0] || null;
  }
}

export function isPersonalEmailProvider(domain: string, companyDomain: string | null) {
  return personalEmailProviders.has(domain) && domain !== companyDomain;
}

function registrableLabel(domain: string) {
  const labels = domain.split(".").filter(Boolean);
  if (labels.length < 2) return domain;
  const suffix = labels.slice(-2).join(".");
  return multiPartPublicSuffixes.has(suffix) && labels.length >= 3
    ? labels.at(-3)!
    : labels.at(-2)!;
}

export function emailDomainMatchesCompany(emailDomain: string, companyDomain: string | null) {
  if (!companyDomain) return true;
  if (emailDomain === companyDomain) return true;
  return registrableLabel(emailDomain) === registrableLabel(companyDomain);
}

export function cleanPersonName(input: string | null | undefined) {
  if (!input?.trim()) return { value: null, changed: false };
  let value = input.trim();
  const prefixPattern = /^(?:professor|prof|dr|mr|mrs|ms|miss|sir)\.?\s+/i;
  const withoutPrefix = value.replace(prefixPattern, "");
  const removedPrefix = withoutPrefix !== value;
  const withoutSymbols = withoutPrefix
    .replace(/[\uFE0E\uFE0F]/gu, "")
    .replace(/[^\p{L}\p{M}\p{N}\s.'’'-]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const removedSymbols = withoutSymbols !== withoutPrefix.replace(/\s+/g, " ").trim();
  value = withoutSymbols.replace(/^[.'’'-]+|[.'’'-]+$/g, "").trim();
  if (removedPrefix || removedSymbols) value = value.split(/\s+/).filter(Boolean)[0] ?? "";
  return { value: value || null, changed: removedPrefix || removedSymbols || value !== input.trim() };
}

function stripCompanySuffix(value: string) {
  let result = value.trim().replace(/[\s,.]+$/, "");
  let previous: string;
  do {
    previous = result;
    for (const suffix of companySuffixes) {
      const next = result.replace(suffix, "").replace(/[\s,.]+$/, "");
      if (next !== result) {
        result = next;
        break;
      }
    }
  } while (result !== previous);
  return result;
}

export function cleanCompanyName(input: string | null | undefined) {
  if (!input?.trim()) return null;
  let value = input.trim().replace(/\s*[-–—|:]\s*powered\s+by\s+ai\b.*$/i, "").trim();
  const alternateName = value.match(/^(.*?)\s+\(([^()]+)\)\s*$/);
  if (alternateName && stripCompanySuffix(alternateName[1]) !== alternateName[1].trim()) {
    value = alternateName[2].trim();
  } else {
    value = stripCompanySuffix(value);
  }
  return value.replace(/^[,\s]+|[,\s]+$/g, "") || null;
}

export function cleanPostFitNameFields(args: {
  rawData: Record<string, unknown>;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  company: string | null;
}) {
  const originalFullName = args.fullName ?? ([args.firstName, args.lastName].filter(Boolean).join(" ") || null);
  const cleanedPerson = cleanPersonName(originalFullName);
  const firstName = cleanedPerson.changed
    ? cleanedPerson.value?.split(/\s+/)[0] ?? null
    : args.firstName;
  const lastName = cleanedPerson.changed ? null : args.lastName;
  const fullName = cleanedPerson.value;
  const company = cleanCompanyName(args.company);
  const rawData = { ...args.rawData };
  for (const key of Object.keys(rawData)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (["firstname", "first"].includes(normalized)) rawData[key] = firstName ?? "";
    else if (["lastname", "last"].includes(normalized)) rawData[key] = lastName ?? "";
    else if (["fullname", "name", "contactname"].includes(normalized)) rawData[key] = fullName ?? "";
    else if (["company", "companyname", "organization", "accountname"].includes(normalized)) rawData[key] = company ?? "";
  }
  return { firstName, lastName, fullName, company, rawData };
}
