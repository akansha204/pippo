"use client";

import { useEffect, useRef, useState } from "react";

const fields = {
  company: "Company name", domain: "Company domain / website", description: "Company description",
  industry: "Industry", employeeCount: "Employee count", country: "Company country",
  location: "Company location", revenue: "Revenue", founded: "Founded year",
} as const;
type Field = keyof typeof fields;
type Config = { mapping: Record<Field, string | null>; required: Field[];
  criteria: { industries: string[]; countries: string[]; employeeMin: number | null; employeeMax: number | null } };
type Summary = { complete: boolean; total: number; ready: number; review: number; missingIdentity: number; coverage: Record<Field, number>; missing: Record<string, number> };
type Review = { headers: string[]; samples: Record<string, string[]>; config: Config; summary: Summary | null; confirmed: boolean; locked: boolean; busy: boolean; importComplete: boolean };

export function ReadinessPanel({ apiUrl, campaignId, onReview, onDirtyChange }: { apiUrl: string; campaignId: string; onReview: () => void; onDirtyChange: (dirty: boolean) => void }) {
  const [data, setData] = useState<Review | null>(null);
  const [draft, setDraft] = useState<Config | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const response = await fetch(`${apiUrl}/api/campaigns/${campaignId}/readiness`, { cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load company evidence settings.");
        if (!disposed) {
          setData(result as Review);
          if (!dirtyRef.current) setDraft(result.config as Config);
          setLoadError("");
        }
      } catch (cause) { if (!disposed) setLoadError(cause instanceof Error ? cause.message : "Could not load evidence settings."); }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3500);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [apiUrl, campaignId, refresh]);
  const edit = (next: Config) => { dirtyRef.current = true; setDirty(true); setDraft(next); onDirtyChange(true); setNotice(""); setError(""); };
  async function check() {
    if (!draft || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${campaignId}/readiness`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...draft, criteria: { ...draft.criteria, industries: draft.criteria.industries.filter(Boolean), countries: draft.criteria.countries.filter(Boolean) } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not start the evidence check.");
      dirtyRef.current = false; setDirty(false); onDirtyChange(false);
      // Clear the previous assessment immediately; scoring must wait for the fresh check.
      setData((previous) => previous ? { ...previous, summary: null, busy: true } : previous);
      setNotice("Evidence check queued. Leads missing required facts will be held for review; no model calls are made.");
      setRefresh((value) => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start the evidence check."); }
    finally { setBusy(false); }
  }
  const disabled = Boolean(busy || data?.locked || data?.busy || !data?.importComplete);
  return <section className="mb-5 rounded-xl border border-indigo-200 bg-white p-5 shadow-sm" aria-labelledby="readiness-title">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-widest text-indigo-600">Before company scoring</p><h2 id="readiness-title" className="mt-1 text-lg font-semibold">Do we have enough company evidence?</h2><p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">Match your columns and confirm what the ICP requires. Missing facts go to review instead of becoming a no-fit decision.</p></div>{data?.summary && <button type="button" onClick={onReview} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">Review incomplete leads ({data.summary.review.toLocaleString()})</button>}</div>
    {(error || loadError) && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error || loadError}</p>}
    {!data && !error && <p className="mt-4 text-sm text-slate-500">Loading company evidence settings…</p>}
    {data && draft && <>
      {data.summary && <>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">{[["Unscored leads assessed", data.summary.total], ["Enough company evidence", data.summary.ready], ["Need more evidence", data.summary.review], ["No company identity", data.summary.missingIdentity]].map(([label, value]) => <div key={label} className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{Number(value).toLocaleString()}</p></div>)}</div>
        <p className="mt-3 text-xs leading-5 text-slate-500">{!data.summary.complete && "Partial assessment — scoring waits until this check finishes. "}Evidence coverage: {Object.entries(fields).map(([key, label]) => `${label}: ${(data.summary!.coverage[key as Field] ?? 0).toLocaleString()}`).join(" · ")}. Coverage describes available evidence, not a fit score.</p>
      </>}
      {!data.importComplete && <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">Finish CSV preprocessing before confirming evidence settings.</p>}
      {data.summary?.complete && data.summary.ready === 0 && data.summary.review > 0 && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-900">No leads have enough evidence for this ICP yet. Review missing fields, choose other source columns where appropriate, or prepare an enriched CSV. No leads have been marked no-fit by this check.</p>}
      {data.busy && data.importComplete && <p role="status" className="mt-4 rounded-lg bg-indigo-50 p-3 text-sm text-indigo-800">A campaign job is queued, running, or paused. Settings are unavailable until it finishes. Resume a paused job from the campaign header.</p>}
      {data.locked && <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">Evidence settings are locked once scoring starts. Existing decisions are retained. Create a new campaign to change the mapping or criteria.</p>}
      <details className="mt-4 rounded-lg border border-slate-200" open={!data.confirmed || dirty || undefined}>
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{data.confirmed ? "Confirmed columns and ICP requirements" : "Review suggested columns and ICP requirements"}</summary>
        <div className="border-t border-slate-100 p-4">
          <p className="mb-4 text-xs leading-5 text-slate-500">Suggestions are a starting point. Confirm whether generic City, State, or Headline columns actually describe the company. Previous fit verdicts and classifier outputs are not evidence. Company name or domain is always needed.</p>
          <fieldset disabled={disabled} className="disabled:opacity-60">
            <legend className="sr-only">Company column mapping and evidence requirements</legend>
            <div className="grid gap-3 md:grid-cols-2">{(Object.entries(fields) as Array<[Field, string]>).map(([key, label]) => <div key={key} className="rounded-lg bg-slate-50 p-3"><label className="block text-xs font-semibold text-slate-700" htmlFor={`mapping-${key}`}>{label}</label><select id={`mapping-${key}`} value={draft.mapping[key] ?? ""} onChange={(event) => edit({ ...draft, mapping: { ...draft.mapping, [key]: event.target.value || null } })} className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2 py-2 text-sm"><option value="">No matching column</option>{data.headers.filter((header) => !/companyfit|titlefit|fitreason|fitstatus|fitresult|classifier|criteria|verdict|score|decision|tier|^fit$|^finalfit$/i.test(header.replace(/[^a-z0-9]/gi, ""))).map((header) => <option key={header} value={header}>{header}</option>)}</select><p className="mt-2 truncate text-[11px] text-slate-500" title={draft.mapping[key] ? data.samples?.[draft.mapping[key]!]?.join(" · ") : ""}>Sample: {draft.mapping[key] ? data.samples?.[draft.mapping[key]!]?.join(" · ") || "No value in the first sample rows" : "Not mapped"}</p><label className="mt-2 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={draft.required.includes(key)} onChange={(event) => edit({ ...draft, required: event.target.checked ? [...draft.required, key] : draft.required.filter((field) => field !== key) })} />Required to evaluate this ICP</label></div>)}</div>
            <h3 className="mt-5 text-sm font-semibold">Company criteria to apply during scoring</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">Confirm these suggestions against the ICP PDF. Specifying a criterion also requires its evidence field. The original ICP and saved prompt still apply.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-xs font-medium">Target industries (comma separated)<input value={draft.criteria.industries.join(", ")} onChange={(event) => edit({ ...draft, criteria: { ...draft.criteria, industries: event.target.value.split(",").map((value) => value.trim()) } })} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label><label className="text-xs font-medium">Target company countries (comma separated)<input value={draft.criteria.countries.join(", ")} onChange={(event) => edit({ ...draft, criteria: { ...draft.criteria, countries: event.target.value.split(",").map((value) => value.trim()) } })} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>{(["employeeMin", "employeeMax"] as const).map((key) => <label key={key} className="text-xs font-medium">{key === "employeeMin" ? "Minimum employees" : "Maximum employees"}<input type="number" min={0} step={1} value={draft.criteria[key] ?? ""} onChange={(event) => edit({ ...draft, criteria: { ...draft.criteria, [key]: event.target.value === "" ? null : Number(event.target.value) } })} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>)}</div>
          </fieldset>
          <p className="mt-3 text-xs leading-5 text-amber-800">A company domain is needed for final outreach checks even if it is optional for company scoring. Emails never substitute for independent company-domain evidence.</p>
        </div>
      </details>
      {dirty && <p className="mt-3 text-xs font-medium text-amber-800">Settings have unsaved changes. Confirm and recheck before starting company scoring.</p>}
      {!data.locked && <button type="button" disabled={disabled} onClick={() => void check()} className="mt-4 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? "Queuing…" : data.confirmed ? "Confirm settings and recheck evidence" : "Confirm settings and check evidence"}</button>}
    </>}
    {notice && <p role="status" className="mt-3 text-xs leading-5 text-indigo-800">{notice}</p>}
  </section>;
}
