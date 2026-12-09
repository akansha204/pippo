"use client";

import { useState } from "react";

type Props = {
  apiUrl: string; campaignId: string; leadId: string; companyDomain: string | null;
  status: string; reason?: string | null; checked: boolean; eligible: boolean; dropReason: string | null;
};
const reasons: Record<string, string> = {
  missing_company_domain: "Company website missing",
  invalid_company_domain: "Company website invalid",
  invalid_email_domain: "Email domain invalid",
  requires_reverification: "Previous result needs a new domain check",
};
export function DomainReview(props: Props) {
  const [domain, setDomain] = useState(props.companyDomain ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const ready = props.eligible && props.checked && props.status === "matched" && !props.dropReason;
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try {
      const response = await fetch(`${props.apiUrl}/api/campaigns/${props.campaignId}/leads/${props.leadId}/company-domain`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ companyDomain: domain, confirmedCompany: confirmed }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not recheck the domain.");
      setNotice(data.readyForOutreach ? "Domain matched. The list will refresh automatically." : "Saved and checked. This lead still needs review or failed an email check.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not recheck the domain."); }
    finally { setBusy(false); }
  }
  return <div className="min-w-44 space-y-2 text-xs">
    <p className={ready ? "font-medium text-emerald-700" : "text-amber-800"}>{ready ? "Ready for outreach" : props.dropReason && props.dropReason !== "company_domain_unverified" ? props.dropReason.replaceAll("_", " ") : props.checked && props.status === "unverified" ? `${reasons[props.reason ?? ""] ?? "Domain not verified"} · needs review` : "Not checked yet"}</p>
    {props.eligible && props.checked && <details><summary className="cursor-pointer font-medium text-indigo-700">{ready ? "Review company website" : "Add website and recheck"}</summary>
      <form onSubmit={save} className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white p-3">
        <label className="block">Company website<input aria-label="Company website for domain verification" required maxLength={2048} value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="https://company.com" className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5" /></label>
        <label className="flex gap-2 leading-5"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} required />I confirm this website belongs to the company shown.</label>
        <p className="leading-5 text-slate-500">Use a company website you verified independently. Email delivery is not checked.</p>
        <button disabled={busy || !confirmed} className="rounded bg-indigo-600 px-2.5 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Checking…" : "Save and recheck"}</button>
        {notice && <p role="status" className="leading-5 text-slate-700">{notice}</p>}
      </form>
    </details>}
  </div>;
}
