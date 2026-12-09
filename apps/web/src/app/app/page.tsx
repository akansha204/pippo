"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ReadinessPanel } from "@/components/readiness-panel";
import { DomainReview } from "@/components/domain-review";
import * as AlertDialog from "@radix-ui/react-alert-dialog";

type Job = {
  id: string;
  status: "queued" | "running" | "paused" | "completed" | "failed";
  stage: string;
  totalRows: number;
  lastCompletedRow: number;
  counts: Record<string, number> | null;
  errorMessage: string | null;
  updatedAt?: string;
};
type Campaign = {
  id: string;
  name: string;
  status: string;
  totalLeads: number;
  icpFileName: string | null;
  icpText?: string | null;
  companyFitPrompt: string | null;
  titleFitPrompt: string | null;
  createdAt: string;
  counts: Record<string, number> | null;
  readinessConfig?: object | null;
  readinessSummary?: { complete: boolean; baselineScored: number; total: number; ready: number; review: number } | null;
  job?: Job | null;
};
type CampaignDetails = { campaign: Campaign; job: Job | null; importErrors: Array<{ id: string; rowNumber: number | null; message: string }>; files?: { csvFileName: string | null; icpFileName: string | null } };
type PromptDrafts = { campaignId: string; companyFitPrompt: string; titleFitPrompt: string };
type QualifiedLead = {
  id: string;
  email: string | null;
  fullName: string | null;
  title: string | null;
  company: string | null;
  companyDomain: string | null;
  companyFitReason: string | null;
  titleFitReason: string | null;
};
type CampaignLead = QualifiedLead & { firstName: string | null; lastName: string | null; companyFit: string; titleFit: string; dropReason: string | null; readinessStatus: string; missingFields: string[]; postFitChecked: boolean; domainCheckStatus: string; domainCheckReason?: string | null };
type CampaignTab = "overview" | "prompts" | "files" | "leads";

const evidenceLabels: Record<string, string> = { company_identity: "company name or domain", employeeCount: "employee count", company: "company name", domain: "company domain", country: "company country", location: "company location", industry: "industry", description: "company description", revenue: "revenue", founded: "founded year" };

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const statusStyle: Record<string, string> = {
  queued: "bg-amber-50 text-amber-700 ring-amber-200",
  processing: "bg-blue-50 text-blue-700 ring-blue-200",
  running: "bg-blue-50 text-blue-700 ring-blue-200",
  completed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  paused: "bg-slate-100 text-slate-600 ring-slate-200",
  failed: "bg-rose-50 text-rose-700 ring-rose-200",
};

function prettyStatus(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (character) => character.toUpperCase());
}

function progress(job: Job | null | undefined) {
  if (!job) return 0;
  if (job.status === "completed") return 100;
  if (job.totalRows <= 0) return 0;
  if (job.stage === "data_readiness") return Math.min(99, Math.round(((job.counts?.dataReadiness ?? 0) / job.totalRows) * 100));
  return Math.min(99, Math.round((job.lastCompletedRow / job.totalRows) * 100));
}

function stageLabel(job: Job | null | undefined) {
  if (!job) return "Waiting to start";
  if (job.status === "completed") {
    if (Object.hasOwn(job.counts ?? {}, "qualified")) return job.counts?.qualified === 0 ? "Complete · no qualified leads" : "Qualified list ready";
    if (Object.hasOwn(job.counts ?? {}, "titleFit")) return "Title fit complete";
    if (Object.hasOwn(job.counts ?? {}, "companyFit")) return "Company fit complete";
    if (Object.hasOwn(job.counts ?? {}, "dataReadiness")) return "Company evidence checked";
    return "Preprocessing complete";
  }
  const labels: Record<string, string> = {
    import: "Importing leads",
    preprocessing: "Preprocessing",
    prompt_generation: "Generating prompts",
    data_readiness: "Checking company evidence",
    company_fit: "Company fit",
    title_fit: "Title fit",
    post_fit_checks: "Post-fit checks",
  };
  return labels[job.stage] ?? prettyStatus(job.stage);
}

function campaignProgress(job: Job | null | undefined) {
  if (!job) return 0;
  if (job.status === "completed") {
    if (Object.hasOwn(job.counts ?? {}, "qualified")) return 100;
    if (Object.hasOwn(job.counts ?? {}, "titleFit")) return 75;
    if (Object.hasOwn(job.counts ?? {}, "companyFit")) return 50;
    if (Object.hasOwn(job.counts ?? {}, "dataReadiness")) return 25;
    if (Object.hasOwn(job.counts ?? {}, "imported")) return 25;
    return 0;
  }
  const stageStart: Record<string, number> = {
    import: 0,
    preprocessing: 0,
    data_readiness: 0.25,
    prompt_generation: 0.25,
    company_fit: 0.25,
    title_fit: 0.5,
    post_fit_checks: 0.75,
  };
  const fraction = Math.min(0.999, progress(job) / 100);
  return Math.round(((stageStart[job.stage] ?? 0) + fraction * 0.25) * 100);
}

function jobActivity(job: Job | null | undefined, now: number) {
  if (!job) return "No processing job has started yet.";
  if (job.status === "queued" && job.counts?.providerRetryAtMs) {
    return `Waiting for provider quota · automatic retry ${new Date(job.counts.providerRetryAtMs).toLocaleString()}.`;
  }
  if (job.status === "queued") return "Queued · waiting for a worker to start this stage.";
  if (job.status === "paused") return "Paused · progress is saved and ready to resume.";
  if (job.status === "completed") return "This stage is complete.";
  if (job.status === "failed") return "This stage stopped with an error.";
  if (!job.updatedAt) return "Running in the background · progress is saved after each batch.";
  const updatedAt = new Date(job.updatedAt).getTime();
  if (!Number.isFinite(updatedAt)) return "Running in the background · progress is saved after each batch.";
  const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  const ago = seconds < 10 ? "just now" : seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
  return `Running in the background · last batch saved ${ago}.`;
}

function nextAction(job: Job | null | undefined) {
  if (!job) return "Create a campaign and upload a lead CSV and ICP PDF to begin.";
  if (job.status === "queued" && job.counts?.providerRetryAtMs) return "No action needed. Progress is saved; Pippo will continue automatically when the provider's limit resets.";
  if (job.status === "queued" || job.status === "running") return "Pippo is working in the background. You can leave this page and return later.";
  if (job.status === "paused") return "Resume the job when you are ready to continue.";
  if (job.status === "failed") {
    if (/HTTP (401|403)|status (401|403)\b/.test(job.errorMessage ?? "")) return "Ask the application owner to correct the model provider credentials or permissions before retrying. Repeated retries will not repair authentication. Saved decisions are kept.";
    if (/HTTP 429|status 429\b/.test(job.errorMessage ?? "")) return "Check the provider's quota and reset time before retrying. Saved decisions are kept.";
    if (job.stage === "data_readiness") return "Confirm your evidence settings and recheck above. Scoring waits for a complete evidence scan.";
    if (job.stage === "company_fit") return "Review the error, then run Company fit again below. Saved decisions are kept; the retry picks up pending leads.";
    if (job.stage === "title_fit") return "Review the error, then run Title fit again below. Saved decisions are kept; the retry picks up pending leads.";
    if (job.stage === "post_fit_checks") return "Review the error, then restart the final checks below. Previously saved lead decisions remain available.";
    return "Review the error details and uploaded files, then create a new campaign to retry import.";
  }
  if (Object.hasOwn(job.counts ?? {}, "qualified")) return job.counts?.qualified === 0
    ? "Campaign complete with no qualified leads. Review the results or download a CSV containing the source column headers."
    : "Your qualified list is ready to review and download.";
  if (Object.hasOwn(job.counts ?? {}, "titleFit")) return "Next, run the final email, domain, and name checks to prepare the qualified list.";
  if (Object.hasOwn(job.counts ?? {}, "companyFit")) {
    if (Number(job.counts?.companyFit ?? 0) === 0) return "No companies passed this stage, so Title fit has no leads to process. Review the fit counts and decisions.";
    return "Next, run Title fit for leads whose companies passed.";
  }
  if (Object.hasOwn(job.counts ?? {}, "dataReadiness")) return "Review the evidence coverage, then score the leads with enough company facts.";
  if (Object.hasOwn(job.counts ?? {}, "imported")) return "Confirm your column mapping and ICP requirements, check evidence, then review prompts before company scoring.";
  return "Review the campaign details and continue with the next available step.";
}

export default function Home() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<CampaignDetails | null>(null);
  const [campaignTab, setCampaignTab] = useState<CampaignTab>("overview");
  const [name, setName] = useState("");
  const [csv, setCsv] = useState<File | null>(null);
  const [icp, setIcp] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [actionError, setActionError] = useState("");
  const [promptDrafts, setPromptDrafts] = useState<PromptDrafts>({ campaignId: "", companyFitPrompt: "", titleFitPrompt: "" });
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptNotice, setPromptNotice] = useState("");
  const [fitBusy, setFitBusy] = useState(false);
  const [fitNotice, setFitNotice] = useState("");
  const [confirmationStage, setConfirmationStage] = useState<"company_fit" | "title_fit" | null>(null);
  const [titleFitBusy, setTitleFitBusy] = useState(false);
  const [titleFitNotice, setTitleFitNotice] = useState("");
  const [postFitBusy, setPostFitBusy] = useState(false);
  const [postFitNotice, setPostFitNotice] = useState("");
  const [qualifiedLeads, setQualifiedLeads] = useState<QualifiedLead[]>([]);
  const [qualifiedTotal, setQualifiedTotal] = useState(0);
  const [qualifiedPage, setQualifiedPage] = useState(0);
  const [campaignLeads, setCampaignLeads] = useState<CampaignLead[]>([]);
  const [campaignLeadsTotal, setCampaignLeadsTotal] = useState(0);
  const [campaignLeadsPage, setCampaignLeadsPage] = useState(0);
  const [companyFitFilter, setCompanyFitFilter] = useState("all");
  const [titleFitFilter, setTitleFitFilter] = useState("all");
  const [evidenceDirty, setEvidenceDirty] = useState(false);
  const [readinessFilter, setReadinessFilter] = useState("all");
  const [readyForOutreachOnly, setReadyForOutreachOnly] = useState(false);
  const [domainReviewOnly, setDomainReviewOnly] = useState(false);
  const [campaignLeadsBusy, setCampaignLeadsBusy] = useState(false);
  const [clockNow, setClockNow] = useState(0);

  const selectedCampaignId = selected?.campaign.id;
  const postFitComplete = Boolean(selected?.job?.status === "completed"
    && selected.job.counts && Object.hasOwn(selected.job.counts, "qualified"));

  const loadCampaigns = useCallback(async () => {
    try {
      const response = await fetch(`${apiUrl}/api/campaigns`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load campaigns.");
      const data = await response.json() as { campaigns: Campaign[] };
      setCampaigns(data.campaigns);
    } catch {
      setActionError("Pippo API is not reachable. Start it with pnpm dev:api.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaigns();
    const interval = window.setInterval(() => void loadCampaigns(), 2500);
    return () => window.clearInterval(interval);
  }, [loadCampaigns]);

  useEffect(() => {
    const interval = window.setInterval(() => setClockNow(Date.now()), 10_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const campaignId = selected?.campaign.id;
    if (!campaignId) return;
    const refresh = async () => {
      try {
        const response = await fetch(`${apiUrl}/api/campaigns/${campaignId}`, { cache: "no-store" });
        if (response.ok) setSelected(await response.json() as CampaignDetails);
      } catch {
        // The dashboard list continues refreshing independently.
      }
    };
    const interval = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(interval);
  }, [selected?.campaign.id]);

  useEffect(() => {
    const job = selected?.job;
    if (!job) return;
    if (job.stage === "company_fit" && job.status !== "queued") setFitNotice("");
    if (job.stage === "title_fit" && job.status !== "queued") setTitleFitNotice("");
    if (job.stage === "post_fit_checks" && job.status !== "queued") setPostFitNotice("");
  }, [selected?.job]);

  useEffect(() => {
    if (!selectedCampaignId || !postFitComplete) return;
    let disposed = false;
    const refreshQualifiedLeads = async () => {
      try {
        const offset = qualifiedPage * 25;
        const response = await fetch(`${apiUrl}/api/campaigns/${selectedCampaignId}/qualified-leads?limit=25&offset=${offset}`, { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as { leads: QualifiedLead[]; total: number };
        if (!disposed) {
          setQualifiedLeads(data.leads);
          setQualifiedTotal(data.total);
        }
      } catch {
        // Keep the last successfully loaded final-list page visible.
      }
    };
    void refreshQualifiedLeads();
    const interval = window.setInterval(() => void refreshQualifiedLeads(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [selectedCampaignId, postFitComplete, qualifiedPage]);

  useEffect(() => {
    if (!selectedCampaignId || campaignTab !== "leads") return;
    let disposed = false;
    const loadLeads = async () => {
      setCampaignLeadsBusy(true);
      const params = new URLSearchParams({ limit: "25", offset: String(campaignLeadsPage * 25) });
      if (readinessFilter !== "all") params.set("readiness", readinessFilter);
      if (readyForOutreachOnly) params.set("readyForOutreach", "true");
      if (domainReviewOnly) params.set("domainReview", "true");
      if (companyFitFilter !== "all") params.set("companyFit", companyFitFilter);
      if (titleFitFilter !== "all") params.set("titleFit", titleFitFilter);
      try {
        const response = await fetch(`${apiUrl}/api/campaigns/${selectedCampaignId}/leads?${params}`, { cache: "no-store" });
        if (!response.ok) throw new Error("Could not load campaign leads.");
        const data = await response.json() as { leads: CampaignLead[]; total: number };
        if (!disposed) {
          setCampaignLeads(data.leads);
          setCampaignLeadsTotal(data.total);
        }
      } catch (error) {
        if (!disposed) setActionError(error instanceof Error ? error.message : "Could not load campaign leads.");
      } finally {
        if (!disposed) setCampaignLeadsBusy(false);
      }
    };
    void loadLeads();
    const interval = window.setInterval(() => void loadLeads(), 5000);
    return () => { disposed = true; window.clearInterval(interval); };
  }, [selectedCampaignId, campaignTab, campaignLeadsPage, companyFitFilter, titleFitFilter, readyForOutreachOnly, readinessFilter, domainReviewOnly]);

  const totals = useMemo(() => campaigns.reduce((sum, campaign) => sum + (campaign.totalLeads ?? 0), 0), [campaigns]);
  const qualifiedAcrossCampaigns = useMemo(() => campaigns.reduce((sum, campaign) => sum + (campaign.counts?.qualified ?? 0), 0), [campaigns]);

  async function createCampaign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    if (!csv || !icp) {
      setFormError("Choose both your lead CSV and ICP PDF.");
      return;
    }
    setSubmitting(true);
    let uploadedCsvKey = "";
    try {
      const uploadResponse = await fetch(`${apiUrl}/api/uploads/csv`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: csv.name, fileSize: csv.size }),
      });
      const upload = await uploadResponse.json() as { url?: string; objectKey?: string; error?: string };
      if (!uploadResponse.ok || !upload.url || !upload.objectKey) throw new Error(upload.error ?? "Could not prepare the CSV upload.");
      uploadedCsvKey = upload.objectKey;

      const fileResponse = await fetch(upload.url, {
        method: "PUT",
        headers: { "Content-Type": "text/csv" },
        body: csv,
      });
      if (!fileResponse.ok) throw new Error("CSV upload failed. Please try again.");

      const form = new FormData();
      form.set("name", name);
      form.set("csvKey", upload.objectKey);
      form.set("csvFileName", csv.name);
      form.set("csvFileSize", String(csv.size));
      form.set("icp", icp);
      const response = await fetch(`${apiUrl}/api/campaigns`, { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Campaign could not be created.");
      uploadedCsvKey = "";
      setShowCreate(false);
      setName("");
      setCsv(null);
      setIcp(null);
      await loadCampaigns();
    } catch (error) {
      if (uploadedCsvKey) {
        await fetch(`${apiUrl}/api/uploads/csv`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ objectKey: uploadedCsvKey }),
        }).catch(() => undefined);
      }
      setFormError(error instanceof Error ? error.message : "Campaign could not be created.");
    } finally {
      setSubmitting(false);
    }
  }

  async function openCampaign(id: string) {
    setActionError("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${id}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not open campaign.");
      setSelected(data as CampaignDetails);
      setCampaignTab("overview");
      setQualifiedPage(0);
      setQualifiedLeads([]);
      setQualifiedTotal(0);
      setCampaignLeadsPage(0);
      setCampaignLeads([]);
      setCampaignLeadsTotal(0);
      setEvidenceDirty(false);
      setReadinessFilter("all");
      setCompanyFitFilter("all");
      setTitleFitFilter("all");
      setReadyForOutreachOnly(false);
      setPromptDrafts({
        campaignId: id,
        companyFitPrompt: data.campaign.companyFitPrompt ?? "",
        titleFitPrompt: data.campaign.titleFitPrompt ?? "",
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not open campaign.");
    }
  }

  async function jobAction(campaignId: string, action: "pause" | "resume") {
    setActionError("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${campaignId}/${action}`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `Could not ${action} import.`);
      await Promise.all([loadCampaigns(), openCampaign(campaignId)]);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `Could not ${action} import.`);
    }
  }

  async function savePrompts() {
    if (!selected || promptDrafts.campaignId !== selected.campaign.id) return;
    setPromptBusy(true);
    setPromptNotice("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${selected.campaign.id}/prompts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyFitPrompt: promptDrafts.companyFitPrompt,
          titleFitPrompt: promptDrafts.titleFitPrompt,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not save prompts.");
      setSelected((current) => current ? { ...current, campaign: data.campaign } : current);
      setPromptDrafts({ campaignId: selected.campaign.id, ...data.campaign });
      setPromptNotice("Prompts saved to this campaign.");
    } catch (error) {
      setPromptNotice(error instanceof Error ? error.message : "Could not save prompts.");
    } finally {
      setPromptBusy(false);
    }
  }

  async function regeneratePrompts() {
    if (!selected) return;
    setPromptBusy(true);
    setPromptNotice("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${selected.campaign.id}/prompts/regenerate`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not regenerate prompts.");
      setSelected((current) => current ? { ...current, campaign: data.campaign } : current);
      setPromptDrafts({
        campaignId: selected.campaign.id,
        companyFitPrompt: data.campaign.companyFitPrompt,
        titleFitPrompt: data.campaign.titleFitPrompt,
      });
      setPromptNotice("Prompts regenerated from the campaign ICP.");
    } catch (error) {
      setPromptNotice(error instanceof Error ? error.message : "Could not regenerate prompts.");
    } finally {
      setPromptBusy(false);
    }
  }

  async function startCompanyFit() {
    if (!selected) return;
    setFitBusy(true);
    setFitNotice("");
    try {
      const response = await fetch(`/api/campaigns/${selected.campaign.id}/company-fit`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not start company fit.");
      setFitNotice("Company-fit job queued. Decisions are saved in batches.");
      await Promise.all([loadCampaigns(), openCampaign(selected.campaign.id)]);
    } catch (error) {
      setFitNotice(error instanceof Error ? error.message : "Could not start company fit.");
    } finally {
      setFitBusy(false);
    }
  }

  async function startTitleFit() {
    if (!selected) return;
    setTitleFitBusy(true);
    setTitleFitNotice("");
    try {
      const response = await fetch(`/api/campaigns/${selected.campaign.id}/title-fit`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not start title fit.");
      setTitleFitNotice("Title-fit job queued. Decisions are saved in batches.");
      await Promise.all([loadCampaigns(), openCampaign(selected.campaign.id)]);
    } catch (error) {
      setTitleFitNotice(error instanceof Error ? error.message : "Could not start title fit.");
    } finally {
      setTitleFitBusy(false);
    }
  }

  async function startPostFitChecks() {
    if (!selected) return;
    setPostFitBusy(true);
    setPostFitNotice("");
    try {
      const response = await fetch(`${apiUrl}/api/campaigns/${selected.campaign.id}/post-fit-checks`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not start post-fit checks.");
      setPostFitNotice("Post-fit checks queued. Pippo will build the final qualified list in the background.");
      await Promise.all([loadCampaigns(), openCampaign(selected.campaign.id)]);
    } catch (error) {
      setPostFitNotice(error instanceof Error ? error.message : "Could not start post-fit checks.");
    } finally {
      setPostFitBusy(false);
    }
  }

  const readyLeads = selected?.campaign.counts?.remainingAfterPreprocessing ?? 0;
  const companyFitCount = selected?.campaign.counts?.companyFit ?? 0;
  const companyNoFitCount = selected?.campaign.counts?.companyNoFit ?? 0;
  const companyFitPending = selected?.campaign.readinessSummary
    ? Math.max(0, selected.campaign.readinessSummary.ready - Math.max(0, companyFitCount + companyNoFitCount - selected.campaign.readinessSummary.baselineScored))
    : Math.max(0, readyLeads - companyFitCount - companyNoFitCount);
  const titleFitCount = selected?.campaign.counts?.titleFit ?? 0;
  const titleNoFitCount = selected?.campaign.counts?.titleNoFit ?? 0;
  const titleFitPending = Math.max(0, companyFitCount - titleFitCount - titleNoFitCount);
  const hasCompanyFitResults = Boolean(selected?.campaign.counts
    && Object.hasOwn(selected.campaign.counts, "companyFit")
    && Object.hasOwn(selected.campaign.counts, "companyNoFit"));
  const hasTitleFitResults = Boolean(selected?.campaign.counts
    && Object.hasOwn(selected.campaign.counts, "titleFit")
    && Object.hasOwn(selected.campaign.counts, "titleNoFit"));
  const hasSavedPrompts = Boolean(selected?.campaign.companyFitPrompt?.trim() && selected.campaign.titleFitPrompt?.trim());
  const postFitActive = selected?.job?.stage === "post_fit_checks"
    && ["queued", "running", "paused"].includes(selected.job.status);
  const titleFitJobCompleted = Boolean((selected?.job?.status === "completed"
    && Object.hasOwn(selected.job.counts ?? {}, "titleFit"))
    || (selected?.job?.stage === "post_fit_checks" && selected.job.status === "failed" && hasTitleFitResults));
  const promptDraftIsDirty = Boolean(selected && promptDrafts.campaignId === selected.campaign.id && (
    promptDrafts.companyFitPrompt !== (selected.campaign.companyFitPrompt ?? "")
    || promptDrafts.titleFitPrompt !== (selected.campaign.titleFitPrompt ?? "")
  ));
  const companyFitReady = ["completed", "failed"].includes(selected?.job?.status ?? "") && Boolean(selected?.campaign.companyFitPrompt?.trim())
    && Boolean(selected?.campaign.readinessConfig && selected.campaign.readinessSummary?.complete) && !evidenceDirty;

  return (
    <main className="min-h-screen bg-[#f7f8fa] text-slate-900">
      <aside className="fixed inset-y-0 left-0 hidden w-[248px] flex-col border-r border-slate-200 bg-white px-5 py-6 lg:flex">
        <Link href="/" className="flex items-center gap-2 text-[22px] font-bold tracking-tight" aria-label="Pippo home">pippo<span className="-ml-2 text-indigo-600">.</span></Link>
        <div className="mt-11 text-[10px] font-bold uppercase tracking-[0.17em] text-slate-400">Workspace</div>
        <div className="mt-3 flex items-center gap-3 rounded-lg bg-indigo-50 px-3 py-2.5 text-sm font-semibold text-indigo-700"><span className="grid size-7 place-items-center rounded-md bg-indigo-100">▦</span>Campaigns</div>
      </aside>

      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-10 flex h-[68px] items-center justify-between border-b border-slate-200 bg-white/90 px-6 backdrop-blur sm:px-9">
          <div className="text-sm text-slate-500">Workspace <span className="px-2 text-slate-300">/</span><span className="font-semibold text-slate-800">Campaigns</span></div>
          <div className="flex items-center gap-3"><span className="hidden text-xs text-slate-500 sm:inline">Lead qualification workspace</span><span className="grid size-8 place-items-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-700">A</span></div>
        </header>

        <section className="mx-auto max-w-6xl px-6 py-9 sm:px-9 sm:py-11">
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600">Lead operations</p><h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-[34px]">Campaigns</h1><p className="mt-2 text-sm text-slate-500">Import lead lists and prepare them for qualification.</p></div>
            <button onClick={() => { setFormError(""); setShowCreate(true); }} className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700"><span className="mr-2">＋</span>New campaign</button>
          </div>

          {actionError && <div className="mt-6 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{actionError}<button className="ml-3 font-semibold underline" onClick={() => setActionError("")}>Dismiss</button></div>}

          <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Campaigns" value={campaigns.length.toLocaleString()} caption="All lead list projects" />
            <Metric label="Leads imported" value={totals.toLocaleString()} caption="Across all campaigns" />
            <Metric label="In progress" value={campaigns.filter((campaign) => ["queued", "processing", "paused"].includes(campaign.status)).length.toLocaleString()} caption="Across the qualification pipeline" />
            <Metric label="Contacts ready" value={qualifiedAcrossCampaigns.toLocaleString()} caption="Passed fit and outreach checks" />
          </div>

          <section className="mt-8 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6"><div><h2 className="font-semibold">Your campaigns</h2><p className="mt-1 text-xs text-slate-500">Track qualification progress and contacts ready for outreach.</p></div><span className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-500">{campaigns.length} total</span></div>
            {loading ? <div className="p-10 text-center text-sm text-slate-500">Loading campaigns…</div> : campaigns.length === 0 ? <div className="px-6 py-16 text-center"><div className="mx-auto grid size-12 place-items-center rounded-xl bg-indigo-50 text-xl text-indigo-600">▦</div><h3 className="mt-4 font-semibold">No campaigns yet</h3><p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-slate-500">Create a campaign with a lead CSV and your ideal customer profile PDF to begin.</p><button onClick={() => setShowCreate(true)} className="mt-5 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Create your first campaign</button></div> : (
              <div className="overflow-x-auto"><table className="w-full min-w-[740px] text-left text-sm"><thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-6 py-3 font-semibold">Campaign</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3 font-semibold">Current stage</th><th className="px-4 py-3 font-semibold">Leads</th><th className="px-4 py-3 font-semibold">Created</th><th className="px-6 py-3" /></tr></thead><tbody className="divide-y divide-slate-100">{campaigns.map((campaign) => <tr key={campaign.id} role="button" tabIndex={0} aria-label={`Open campaign ${campaign.name}`} onClick={() => void openCampaign(campaign.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void openCampaign(campaign.id); } }} className="group cursor-pointer outline-none transition-colors hover:bg-indigo-50/60 focus-visible:bg-indigo-50/60"><td className="px-6 py-4"><span className="font-semibold text-slate-800 group-hover:text-indigo-700">{campaign.name}</span><div className="mt-1 text-xs text-slate-400">ICP · {campaign.icpFileName ?? "PDF"}</div></td><td className="px-4 py-4"><Status value={campaign.status} /></td><td className="w-52 px-4 py-4"><div className="mb-1.5 text-xs text-slate-500">{stageLabel(campaign.job)}</div><div className="flex items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${campaignProgress(campaign.job)}%` }} /></div><span className="w-8 text-right text-xs text-slate-500">{campaignProgress(campaign.job)}%</span></div></td><td className="px-4 py-4 font-medium text-slate-700">{campaign.totalLeads.toLocaleString()}</td><td className="px-4 py-4 text-xs text-slate-500">{new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(campaign.createdAt))}</td><td className="px-6 py-4 text-right"><span className="text-slate-400 transition group-hover:text-indigo-600" aria-hidden="true">→</span></td></tr>)}</tbody></table></div>
            )}
          </section>
          <p className="mt-5 text-center text-xs text-slate-400">Email preprocessing removes blank, malformed and duplicate addresses. Company-fit scoring runs in background batches.</p>
        </section>
      </div>

      {showCreate && <div className="fixed inset-0 z-30 overflow-y-auto bg-[#f7f8fa]"><div className="min-h-screen lg:pl-[248px]"><aside className="fixed inset-y-0 left-0 hidden w-[248px] border-r border-slate-200 bg-white px-5 py-6 lg:block"><Link href="/" className="text-[22px] font-bold tracking-tight" aria-label="Pippo home">pippo<span className="text-indigo-600">.</span></Link><p className="mt-11 text-[10px] font-bold uppercase tracking-[0.17em] text-slate-400">Workspace</p><button onClick={() => setShowCreate(false)} className="mt-3 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">▦ <span>Campaigns</span></button></aside><header className="sticky top-0 z-10 flex h-[68px] items-center justify-between border-b border-slate-200 bg-white/90 px-6 backdrop-blur sm:px-9"><div className="text-sm text-slate-500"><button onClick={() => setShowCreate(false)}>Campaigns</button><span className="px-2 text-slate-300">/</span><span className="font-semibold text-slate-800">Create campaign</span></div><span className="text-xs text-slate-500">Lead qualification workspace</span></header><section className="mx-auto max-w-3xl px-6 py-9 sm:px-9 sm:py-11"><button onClick={() => setShowCreate(false)} className="text-sm font-medium text-slate-500 hover:text-slate-800">← Back to campaigns</button><div className="mt-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"><p className="text-xs font-bold uppercase tracking-widest text-indigo-600">New campaign</p><h2 className="mt-2 text-2xl font-semibold">Create campaign</h2><p className="mt-2 text-sm text-slate-500">Upload your CSV and ICP PDF. Pippo will process the leads in background batches.</p>
        <form onSubmit={createCampaign} className="mt-6 space-y-5"><label className="block"><span className="text-sm font-medium text-slate-700">Campaign name</span><input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Honeybadger — Tech Companies" className="mt-2 w-full rounded-lg border border-slate-200 px-3.5 py-3 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" /></label>
          <FileField title="Lead list CSV" description="Contact records with a header row · up to 25 MB" accept=".csv,text/csv" file={csv} onChange={setCsv} />
          <FileField title="Ideal customer profile PDF" description="Describe the companies and roles you want · up to 5 MB" accept=".pdf,application/pdf" file={icp} onChange={setIcp} />
          {formError && <p className="rounded-lg bg-rose-50 px-3.5 py-3 text-sm text-rose-700">{formError}</p>}
          <div className="flex justify-end gap-3 border-t border-slate-100 pt-5"><button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancel</button><button disabled={submitting} className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-60">{submitting ? "Uploading…" : "Create and process"}</button></div>
        </form></div></section></div></div>}

      {selected && <div className="fixed inset-0 z-30 overflow-y-auto bg-[#f7f8fa]"><aside className="fixed inset-y-0 left-0 z-10 hidden w-[248px] border-r border-slate-200 bg-white px-5 py-6 lg:block"><Link href="/app" className="text-[22px] font-bold tracking-tight">pippo<span className="text-indigo-600">.</span></Link><p className="mt-11 text-[10px] font-bold uppercase tracking-[0.17em] text-slate-400">Workspace</p><button onClick={() => setSelected(null)} className="mt-3 flex w-full items-center gap-3 rounded-lg bg-indigo-50 px-3 py-2.5 text-sm font-semibold text-indigo-700">▦ <span>Campaigns</span></button><div className="mt-2 flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-500">⚙ <span>Settings</span></div></aside><div className="min-h-screen lg:pl-[248px]"><header className="sticky top-0 z-10 flex h-[68px] items-center justify-between border-b border-slate-200 bg-white/90 px-5 backdrop-blur sm:px-9"><div className="flex min-w-0 items-center gap-3"><button onClick={() => setSelected(null)} className="text-lg text-slate-500 hover:text-indigo-600" aria-label="Back to campaigns">←</button><div className="truncate text-sm font-semibold text-slate-800">{selected.campaign.name}</div></div><Status value={selected.job?.status ?? selected.campaign.status} /></header><section className="mx-auto max-w-6xl px-5 py-6 sm:px-9 sm:py-9"><div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600">Campaign workspace</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">{selected.campaign.name}</h1></div>{selected.job?.status === "running" ? <button onClick={() => void jobAction(selected.campaign.id, "pause")} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold hover:bg-slate-50">Pause job</button> : selected.job?.status === "paused" ? <button onClick={() => void jobAction(selected.campaign.id, "resume")} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700">Resume job</button> : null}</div><nav className="mt-6 flex gap-6 overflow-x-auto border-b border-slate-200" aria-label="Campaign sections">{(["overview", "prompts", "files", "leads"] as CampaignTab[]).map((tab) => <button key={tab} onClick={() => setCampaignTab(tab)} className={`shrink-0 border-b-2 px-1 pb-3 text-sm font-medium capitalize ${campaignTab === tab ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{tab}</button>)}</nav><div className="pt-6">
        <div className={campaignTab === "overview" ? "" : "hidden"}>
        <ReadinessPanel key={selected.campaign.id} apiUrl={apiUrl} campaignId={selected.campaign.id} onDirtyChange={setEvidenceDirty} onReview={() => { setDomainReviewOnly(false); setReadinessFilter("needs_review"); setReadyForOutreachOnly(false); setCompanyFitFilter("all"); setTitleFitFilter("all"); setCampaignLeadsPage(0); setCampaignLeads([]); setCampaignTab("leads"); }} />
        </div>
        {campaignTab === "overview" && <>
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Qualification progress</h2>
              <p className="mt-1 text-xs text-slate-500">{stageLabel(selected.job)} · {(Object.hasOwn(selected.job?.counts ?? {}, "dataReadiness") ? selected.job?.counts?.dataReadiness ?? 0 : selected.job?.lastCompletedRow ?? 0).toLocaleString()} of {selected.job?.totalRows.toLocaleString() ?? 0} {selected.job?.stage === "import" || selected.job?.stage === "preprocessing" ? "CSV rows processed" : selected.job?.stage === "data_readiness" ? "leads checked" : "leads scored"}</p>
              <p className="mt-1 text-xs text-slate-500" aria-live="polite">{jobActivity(selected.job, clockNow)}</p>
            </div>
            <Status value={selected.job?.status ?? selected.campaign.status} />
          </div>
          <div className="mt-6 grid grid-cols-5 gap-1">
            {["Import", "Clean", "Company Fit", "Title Fit", "Finalize"].map((step, index) => {
              const activeIndex = selected.job?.status === "completed"
                ? (postFitComplete ? 5 : hasTitleFitResults ? 4 : hasCompanyFitResults ? 3 : 2)
                : ({ import: 0, preprocessing: 1, prompt_generation: 1, data_readiness: 2, company_fit: 2, title_fit: 3, post_fit_checks: 4 }[selected.job?.stage ?? "import"] ?? 0);
              const complete = index < activeIndex;
              const active = index === activeIndex && activeIndex < 5;
              const skipped = postFitComplete && ((index === 3 && companyFitCount === 0) || (index === 4 && titleFitCount === 0));
              return <div key={step} className="relative text-center">
                <div className={`mx-auto grid size-8 place-items-center rounded-full border-2 text-xs font-bold ${skipped ? "border-slate-200 bg-slate-100 text-slate-500" : complete ? "border-indigo-600 bg-indigo-600 text-white" : active ? "border-indigo-600 bg-white text-indigo-700 ring-4 ring-indigo-50" : "border-slate-300 bg-white text-slate-400"}`}>{skipped ? "–" : complete ? "✓" : index + 1}</div>
                <p className={`mt-2 text-[10px] font-medium sm:text-xs ${complete || active ? "text-slate-800" : "text-slate-400"}`}>{step}</p>
                {skipped && <p className="mt-1 text-[10px] text-slate-500">Skipped · no eligible leads</p>}
              </div>;
            })}
          </div>
          <div className="mt-5 flex items-center justify-between text-sm">
            <span className="font-medium">{selected.job?.stage === "company_fit" ? "Company Fit" : selected.job?.stage === "title_fit" ? "Title Fit" : selected.job?.stage === "post_fit_checks" ? "Finalize" : selected.job?.stage === "prompt_generation" ? "Prompt generation" : "Import and cleaning"}</span>
            <span className="text-slate-500">{campaignProgress(selected.job)}% of this workflow</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Campaign workflow progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={campaignProgress(selected.job)}>
            <div className={`h-full transition-all ${selected.job?.status === "failed" ? "bg-rose-500" : selected.job?.status === "completed" ? "bg-emerald-500" : "bg-blue-600"}`} style={{ width: `${campaignProgress(selected.job)}%` }} />
          </div>
          {selected.job?.status === "failed" && <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4">
            <p className="text-sm font-semibold text-rose-900">This stage stopped before it finished</p>
            <p className="mt-1 break-words text-sm leading-5 text-rose-800">{selected.job.errorMessage ?? "Pippo could not finish this stage. Check the campaign and try again."}</p>
            <p className="mt-2 text-xs leading-5 text-rose-800">{nextAction(selected.job)}</p>
          </div>}
          {selected.job?.status !== "failed" && <div className="mt-4 rounded-lg bg-slate-50 px-4 py-3">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{selected.job?.status === "queued" && selected.job.counts?.providerRetryAtMs ? "Waiting for provider quota" : "Next step"}</p>
            {selected.job?.status === "queued" && selected.job.counts?.providerRetryAtMs && <p className="mt-1 text-sm leading-5 text-amber-800">{selected.job.errorMessage}</p>}
            <p className="mt-1 text-sm leading-5 text-slate-700">{nextAction(selected.job)}</p>
          </div>}
          {postFitComplete && <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <div><p className="text-sm font-semibold text-emerald-950">{selected.campaign.counts?.qualified === 0 ? "Campaign complete · no qualified leads" : `${(selected.campaign.counts?.qualified ?? 0).toLocaleString()} contacts are ready for outreach`}</p><p className="mt-1 text-xs leading-5 text-emerald-800">{selected.campaign.counts?.qualified === 0
              ? companyFitCount === 0 ? "No companies matched your criteria. Title fit and final checks were skipped because no leads were eligible."
                : titleFitCount === 0 ? "No contacts matched your target roles. Final checks were skipped because no leads were eligible."
                  : "No contacts passed all final checks. Review the drop reasons; your CSV will contain column headers only."
              : "Both fit checks passed and email/domain checks are clear. Review the match reasons before you export."}</p></div>
            <div className="flex flex-wrap gap-2"><button type="button" onClick={() => { setReadyForOutreachOnly(true); setDomainReviewOnly(false); setReadinessFilter("all"); setCompanyFitFilter("all"); setTitleFitFilter("all"); setCampaignLeadsPage(0); setCampaignTab("leads"); }} className="rounded-lg bg-emerald-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800">Review contact-ready leads</button><a href={`${apiUrl}/api/campaigns/${selected.campaign.id}/qualified-leads.csv`} className="rounded-lg border border-emerald-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100">Export ready list</a></div>
          </div>}
        </section>
        </>}
        {campaignTab === "prompts" && <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Qualification prompts</h3><p className="mt-1 text-xs leading-5 text-slate-500">Generated from this campaign’s ICP after preprocessing. Edit them before fit scoring.</p></div>{selected.job?.status === "completed" && <button type="button" disabled={promptBusy} onClick={() => void regeneratePrompts()} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Regenerate from ICP</button>}</div>
          {!hasSavedPrompts ? <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Prompts will appear when preprocessing completes successfully.</p> : <div className="mt-4 space-y-4">
            <label className="block"><span className="text-sm font-medium text-slate-700">Company-fit prompt</span><textarea rows={9} maxLength={20_000} value={promptDrafts.campaignId === selected.campaign.id ? promptDrafts.companyFitPrompt : selected.campaign.companyFitPrompt ?? ""} onChange={(event) => setPromptDrafts((draft) => ({ ...draft, campaignId: selected.campaign.id, companyFitPrompt: event.target.value }))} className="mt-2 w-full resize-y rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-xs leading-5 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" /></label>
            <label className="block"><span className="text-sm font-medium text-slate-700">Title-fit prompt</span><textarea rows={9} maxLength={20_000} value={promptDrafts.campaignId === selected.campaign.id ? promptDrafts.titleFitPrompt : selected.campaign.titleFitPrompt ?? ""} onChange={(event) => setPromptDrafts((draft) => ({ ...draft, campaignId: selected.campaign.id, titleFitPrompt: event.target.value }))} className="mt-2 w-full resize-y rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-xs leading-5 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" /></label>
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-slate-500">Prompts are stored with this campaign.</span><button type="button" disabled={promptBusy} onClick={() => void savePrompts()} className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{promptBusy ? "Saving…" : "Save prompts"}</button></div>
          </div>}
          {promptNotice && <p className={`mt-3 text-xs ${promptNotice.includes("Could not") || promptNotice.includes("must be") ? "text-rose-700" : "text-emerald-700"}`}>{promptNotice}</p>}
        </section>}
        {campaignTab === "overview" && <>
        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Company fit</h3><p className="mt-1 text-xs leading-5 text-slate-500">Compare each remaining company with the campaign ICP. Results are saved in batches of up to 10.</p></div>{selected.job?.stage === "company_fit" && <Status value={selected.job.status} />}</div>
          {(selected.job?.status === "completed" || selected.job?.stage === "company_fit") && readyLeads > 0 ? <>
            <div className="mt-4 grid grid-cols-3 gap-2"><div className="rounded-lg bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Fit</p><p className="mt-1 text-xl font-semibold text-emerald-800">{companyFitCount.toLocaleString()}</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-600">No fit</p><p className="mt-1 text-xl font-semibold text-slate-800">{companyNoFitCount.toLocaleString()}</p></div><div className="rounded-lg bg-indigo-50 p-3"><p className="text-xs text-indigo-700">Pending</p><p className="mt-1 text-xl font-semibold text-indigo-800">{companyFitPending.toLocaleString()}</p></div></div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3"><p className="max-w-xs text-xs leading-5 text-slate-500">Company names/domains and available industry, size, location, and description facts go to your configured LLM provider.</p><button type="button" disabled={!companyFitReady || !(selected.campaign.readinessSummary?.ready ?? 0) || !companyFitPending || promptDraftIsDirty || fitBusy} onClick={() => setConfirmationStage("company_fit")} className="rounded-lg bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">{fitBusy ? "Starting…" : selected.job?.stage === "company_fit" && ["queued", "running", "paused"].includes(selected.job.status) ? "Company fit in progress" : "Run company fit"}</button></div>
            {!selected.campaign.readinessSummary && <p className="mt-2 text-xs text-amber-800">Confirm the evidence settings above and finish the check before starting company fit.</p>}
            {promptDraftIsDirty && <p className="mt-2 text-xs text-amber-700">Save prompt edits before starting company fit.</p>}
          </> : selected.job?.status !== "completed" ? <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Company fit becomes available after preprocessing completes.</p> : <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No preprocessed leads are waiting for company fit.</p>}
          {fitNotice && <p className={`mt-3 text-xs ${fitNotice.includes("required") || fitNotice.includes("Could not") || fitNotice.includes("Configure") ? "text-rose-700" : "text-emerald-700"}`}>{fitNotice}</p>}
        </section>
        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Title fit</h3><p className="mt-1 text-xs leading-5 text-slate-500">Evaluate job titles only for leads whose companies passed company fit. Results are saved in batches of up to 40.</p></div>{selected.job?.stage === "title_fit" && <Status value={selected.job.status} />}</div>
          {!hasCompanyFitResults ? <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Title fit becomes available after company-fit scoring completes.</p> : <>
            <div className="mt-4 grid grid-cols-3 gap-2"><div className="rounded-lg bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Fit</p><p className="mt-1 text-xl font-semibold text-emerald-800">{titleFitCount.toLocaleString()}</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-600">No fit</p><p className="mt-1 text-xl font-semibold text-slate-800">{titleNoFitCount.toLocaleString()}</p></div><div className="rounded-lg bg-indigo-50 p-3"><p className="text-xs text-indigo-700">Pending</p><p className="mt-1 text-xl font-semibold text-indigo-800">{titleFitPending.toLocaleString()}</p></div></div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3"><p className="max-w-xs text-xs leading-5 text-slate-500">Only job titles and the title-fit prompt are sent to your LLM provider. Contact names and email addresses stay in Pippo.</p><button type="button" disabled={titleFitPending === 0 || promptDraftIsDirty || titleFitBusy || ["queued", "running", "paused"].includes(selected.job?.status ?? "")} onClick={() => setConfirmationStage("title_fit")} className="rounded-lg bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">{titleFitBusy ? "Starting…" : selected.job?.stage === "title_fit" && ["queued", "running", "paused"].includes(selected.job.status) ? "Title fit in progress" : "Run title fit"}</button></div>
            {titleFitNotice && <p className={`mt-3 text-xs ${titleFitNotice.includes("required") || titleFitNotice.includes("Could not") || titleFitNotice.includes("Enter") ? "text-rose-700" : "text-emerald-700"}`}>{titleFitNotice}</p>}
          </>}
        </section>
        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Post-fit checks</h3><p className="mt-1 text-xs leading-5 text-slate-500">Drop personal mailbox addresses and company-domain mismatches, then clean person and company names for export.</p></div>{selected.job?.stage === "post_fit_checks" && <Status value={selected.job.status} />}</div>
          {!hasTitleFitResults ? <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Post-fit checks become available after title-fit scoring completes.</p> : <>
            {postFitComplete ? <div className="mt-4 grid grid-cols-3 gap-2"><div className="rounded-lg bg-rose-50 p-3"><p className="text-xs text-rose-700">Personal email drops</p><p className="mt-1 text-xl font-semibold text-rose-800">{(selected.campaign.counts?.personalEmailDropped ?? 0).toLocaleString()}</p></div><div className="rounded-lg bg-amber-50 p-3"><p className="text-xs text-amber-700">Domain mismatch drops</p><p className="mt-1 text-xl font-semibold text-amber-800">{(selected.campaign.counts?.domainMismatchDropped ?? 0).toLocaleString()}</p></div><div className="rounded-lg bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Qualified</p><p className="mt-1 text-xl font-semibold text-emerald-800">{(selected.campaign.counts?.qualified ?? 0).toLocaleString()}</p></div></div> : <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs leading-5 text-slate-500">Checks run in database batches. The final list appears when processing completes.</p><button type="button" disabled={!titleFitJobCompleted || postFitActive || postFitBusy} onClick={() => void startPostFitChecks()} className="rounded-lg bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">{postFitBusy ? "Starting…" : selected.job?.stage === "post_fit_checks" && selected.job.status === "failed" ? "Retry post-fit checks" : postFitActive ? "Checks in progress" : "Run post-fit checks"}</button></div>}
            {postFitNotice && <p className={`mt-3 text-xs ${postFitNotice.includes("Could not") || postFitNotice.includes("Complete") || postFitNotice.includes("already") ? "text-rose-700" : "text-emerald-700"}`}>{postFitNotice}</p>}
          </>}
        </section>
        </>}
        {campaignTab === "files" && <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-7"><div><h2 className="font-semibold">Campaign files</h2><p className="mt-1 text-sm text-slate-500">Source files used to create this campaign.</p></div><div className="mt-5 grid gap-4 sm:grid-cols-2"><article className="rounded-xl border border-slate-200 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Leads CSV</p><h3 className="mt-2 break-all font-medium">{selected.files?.csvFileName ?? "Source CSV"}</h3><p className="mt-1 text-xs text-slate-500">Uploaded lead list · {selected.campaign.totalLeads.toLocaleString()} rows imported</p><a href={`${apiUrl}/api/campaigns/${selected.campaign.id}/files/csv`} className="mt-4 inline-flex rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Download source CSV</a></article><article className="rounded-xl border border-slate-200 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Ideal customer profile</p><h3 className="mt-2 break-all font-medium">{selected.files?.icpFileName ?? selected.campaign.icpFileName ?? "ICP PDF"}</h3><p className="mt-1 text-xs text-slate-500">PDF text was extracted during upload and used to generate qualification prompts.</p></article></div><div className="mt-5 rounded-xl bg-slate-50 p-4"><h3 className="text-sm font-semibold">Extracted ICP text</h3><pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap text-xs leading-5 text-slate-600">{selected.campaign.icpText || "No extracted text is available."}</pre></div></section>}
        {campaignTab === "leads" && <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 px-5 py-4">
            <div><h2 className="font-semibold">Prospect review</h2><p className="mt-1 text-xs text-slate-500">See why each company and contact matched. Review one page at a time.</p></div>
            <div className="flex flex-wrap gap-2">
              {postFitComplete && <button type="button" aria-pressed={readyForOutreachOnly} onClick={() => { const next = !readyForOutreachOnly; setReadyForOutreachOnly(next); setDomainReviewOnly(false); setReadinessFilter("all"); setCompanyFitFilter("all"); setTitleFitFilter("all"); setCampaignLeadsPage(0); }} className={`rounded-lg border px-3 py-2 text-xs font-semibold ${readyForOutreachOnly ? "border-emerald-700 bg-emerald-700 text-white" : "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"}`}>{readyForOutreachOnly ? "Showing contact-ready" : "Show contact-ready only"}</button>}
              <button type="button" aria-pressed={domainReviewOnly} onClick={() => { setDomainReviewOnly(!domainReviewOnly); setReadyForOutreachOnly(false); setReadinessFilter("all"); setCompanyFitFilter("all"); setTitleFitFilter("all"); setCampaignLeadsPage(0); setCampaignLeads([]); }} className={`rounded-lg border px-3 py-2 text-xs font-semibold ${domainReviewOnly ? "border-amber-600 bg-amber-100 text-amber-900" : "border-slate-200 bg-white text-slate-700"}`}>Domains needing review</button>
              <select aria-label="Filter by evidence readiness" value={readinessFilter} onChange={(event) => { setDomainReviewOnly(false); setReadyForOutreachOnly(false); setReadinessFilter(event.target.value); setCampaignLeadsPage(0); setCampaignLeads([]); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"><option value="all">Evidence: All</option><option value="needs_review">Evidence: Needs review</option><option value="ready">Evidence: Sufficient</option><option value="unreviewed">Evidence: Not checked</option></select>
              <select aria-label="Filter by company fit" value={companyFitFilter} onChange={(event) => { setReadyForOutreachOnly(false); setCompanyFitFilter(event.target.value); setCampaignLeadsPage(0); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"><option value="all">Company Fit: All</option><option value="fit">Company Fit: Fit</option><option value="no_fit">Company Fit: No fit</option><option value="pending">Company Fit: Pending</option><option value="dropped">Company Fit: Dropped</option></select>
              <select aria-label="Filter by title fit" value={titleFitFilter} onChange={(event) => { setReadyForOutreachOnly(false); setTitleFitFilter(event.target.value); setCampaignLeadsPage(0); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"><option value="all">Title Fit: All</option><option value="fit">Title Fit: Fit</option><option value="no_fit">Title Fit: No fit</option><option value="pending">Title Fit: Pending</option><option value="dropped">Title Fit: Dropped</option></select>
              {postFitComplete && <a href={`${apiUrl}/api/campaigns/${selected.campaign.id}/qualified-leads.csv`} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white">Export ready list</a>}
            </div>
          </div>
          {readyForOutreachOnly && <p className="border-b border-emerald-100 bg-emerald-50/60 px-5 py-2.5 text-xs text-emerald-900">Showing leads with company fit, title fit, and all post-fit checks passed.</p>}
          <div className="overflow-x-auto"><table className="w-full min-w-[1100px] text-left text-sm"><thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-5 py-3">Prospect</th><th className="px-4 py-3">Company</th><th className="px-4 py-3">Company match</th><th className="px-4 py-3">Role match</th><th className="px-4 py-3">Email</th><th className="px-4 py-3">Outreach checks</th></tr></thead><tbody className="divide-y divide-slate-100">
            {campaignLeadsBusy && campaignLeads.length === 0 ? <tr><td colSpan={6} className="px-5 py-10 text-center text-sm text-slate-500">Loading prospects…</td></tr> : campaignLeads.length === 0 ? <tr><td colSpan={6} className="px-5 py-10 text-center text-sm text-slate-500">No prospects match this view. Clear a filter or check another fit stage.</td></tr> : campaignLeads.map((lead) => <tr key={lead.id} className="align-top hover:bg-slate-50/70">
              <td className="px-5 py-3"><p className="font-medium text-slate-800">{lead.fullName ?? lead.firstName ?? "Name unavailable"}</p><p className="mt-1 text-xs text-slate-500">{lead.title ?? "Title unavailable"}</p></td>
              <td className="px-4 py-3"><p className="font-medium text-slate-700">{lead.company ?? "Company unavailable"}</p><p className="mt-1 text-xs text-slate-500">{lead.companyDomain ?? ""}</p></td>
              <td className="max-w-[260px] px-4 py-3"><FitBadge value={lead.companyFit} /><p className="mt-1.5 line-clamp-3 text-xs leading-5 text-slate-600">{lead.readinessStatus === "needs_review" && lead.companyFit === "pending" ? `Needs evidence: ${lead.missingFields.map((field) => evidenceLabels[field] ?? field).join(", ")}` : lead.companyFitReason ?? (lead.companyFit === "pending" ? "Company has not been reviewed yet." : "No explanation was saved.")}</p></td>
              <td className="max-w-[260px] px-4 py-3"><FitBadge value={lead.titleFit} /><p className="mt-1.5 line-clamp-3 text-xs leading-5 text-slate-600">{lead.titleFitReason ?? (lead.titleFit === "pending" ? "Role has not been reviewed yet." : "No explanation was saved.")}</p></td>
              <td className="px-4 py-3 text-slate-700">{lead.email ?? "Email unavailable"}</td>
              <td className="px-4 py-3"><DomainReview apiUrl={apiUrl} campaignId={selected.campaign.id} leadId={lead.id} companyDomain={lead.companyDomain} status={lead.domainCheckStatus} reason={lead.domainCheckReason} checked={lead.postFitChecked} eligible={lead.companyFit === "fit" && lead.titleFit === "fit"} dropReason={lead.dropReason} /></td>
            </tr>)}
          </tbody></table></div>
          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500"><span>{campaignLeadsTotal ? `${campaignLeadsPage * 25 + 1}–${Math.min(campaignLeadsPage * 25 + campaignLeads.length, campaignLeadsTotal)} of ${campaignLeadsTotal.toLocaleString()}` : "0 prospects"}</span><div className="flex gap-2"><button disabled={campaignLeadsPage === 0} onClick={() => setCampaignLeadsPage((page) => Math.max(0, page - 1))} className="rounded-md border border-slate-200 px-3 py-1.5 disabled:opacity-40">Previous</button><button disabled={(campaignLeadsPage + 1) * 25 >= campaignLeadsTotal} onClick={() => setCampaignLeadsPage((page) => page + 1)} className="rounded-md border border-slate-200 px-3 py-1.5 disabled:opacity-40">Next</button></div></div>
        </section>}
        {campaignTab === "leads" && postFitComplete && <details className="mt-5 overflow-hidden rounded-xl border border-slate-200 bg-white"><summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-slate-800">Final qualified list · {qualifiedTotal.toLocaleString()} leads</summary><div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5"><div><h3 className="font-semibold">Final qualified list</h3><p className="mt-1 text-xs text-slate-500">{qualifiedTotal.toLocaleString()} qualified leads · fit prompts are saved below.</p></div><a href={`${apiUrl}/api/campaigns/${selected.campaign.id}/qualified-leads.csv`} className="rounded-lg bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700">Download CSV</a></div>
          <details className="border-b border-slate-100 px-4 py-3 sm:px-5"><summary className="cursor-pointer text-sm font-medium text-slate-700">Qualification prompts used</summary><div className="mt-3 space-y-3"><div><p className="text-xs font-semibold text-slate-500">Company fit</p><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs leading-5">{selected.campaign.companyFitPrompt}</pre></div><div><p className="text-xs font-semibold text-slate-500">Title fit</p><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs leading-5">{selected.campaign.titleFitPrompt}</pre></div></div></details>
          {qualifiedLeads.length === 0 ? <p className="px-5 py-10 text-center text-sm text-slate-500">No leads passed all qualification and data checks.</p> : <><div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-sm"><thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-5 py-3 font-semibold">Name</th><th className="px-4 py-3 font-semibold">Title</th><th className="px-4 py-3 font-semibold">Company</th><th className="px-4 py-3 font-semibold">Email</th></tr></thead><tbody className="divide-y divide-slate-100">{qualifiedLeads.map((lead) => <tr key={lead.id}><td className="px-5 py-3 font-medium text-slate-800">{lead.fullName ?? "—"}</td><td className="px-4 py-3 text-slate-600">{lead.title ?? "—"}</td><td className="px-4 py-3 text-slate-600">{lead.company ?? "—"}</td><td className="px-4 py-3 text-slate-600">{lead.email ?? "—"}</td></tr>)}</tbody></table></div><div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500"><span>Showing {qualifiedTotal === 0 ? 0 : qualifiedPage * 25 + 1}–{Math.min(qualifiedPage * 25 + qualifiedLeads.length, qualifiedTotal)} of {qualifiedTotal.toLocaleString()}</span><div className="flex gap-2"><button type="button" disabled={qualifiedPage === 0} onClick={() => setQualifiedPage((page) => Math.max(0, page - 1))} className="rounded-md border border-slate-200 px-3 py-1.5 disabled:opacity-40">Previous</button><button type="button" disabled={(qualifiedPage + 1) * 25 >= qualifiedTotal} onClick={() => setQualifiedPage((page) => page + 1)} className="rounded-md border border-slate-200 px-3 py-1.5 disabled:opacity-40">Next</button></div></div></>}
        </div></details>}
        {campaignTab === "overview" && <><h3 className="mt-7 font-semibold">Processing summary</h3><p className="mt-1 text-xs leading-5 text-slate-500">Counts update as each processing batch is saved.</p><div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">{[["Total imported leads", selected.campaign.counts?.imported ?? 0], ["Remaining after preprocessing", selected.campaign.counts?.remainingAfterPreprocessing ?? 0], ["Blank email drops", selected.campaign.counts?.blankEmailDropped ?? 0], ["Malformed email drops", selected.campaign.counts?.malformedEmailDropped ?? 0], ["Duplicate email drops", selected.campaign.counts?.duplicateEmailDropped ?? 0], ["Company fit", selected.campaign.counts?.companyFit ?? 0], ["Company no-fit", selected.campaign.counts?.companyNoFit ?? 0], ["Title fit", selected.campaign.counts?.titleFit ?? 0], ["Title no-fit", selected.campaign.counts?.titleNoFit ?? 0], ["Personal email drops", selected.campaign.counts?.personalEmailDropped ?? 0], ["Domain mismatch drops", selected.campaign.counts?.domainMismatchDropped ?? 0], ["Company domain unverified", selected.campaign.counts?.domainUnverified ?? 0], ["Held for more evidence", selected.campaign.readinessSummary?.review ?? 0], ["Final qualified leads", selected.campaign.counts?.qualified ?? 0], ["CSV row errors", selected.campaign.counts?.importErrors ?? 0]].map(([label, value]) => <div key={label} className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-semibold">{Number(value).toLocaleString()}</p></div>)}</div>
        <h3 className="mt-7 font-semibold">Import row errors</h3>{selected.importErrors.length === 0 ? <p className="mt-2 text-sm text-slate-500">No malformed CSV rows recorded.</p> : <ul className="mt-3 space-y-2">{selected.importErrors.map((error) => <li key={error.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><span className="font-semibold">Row {error.rowNumber ?? "?"}:</span> {error.message}</li>)}</ul>}</>}
      </div></section></div></div>}
      <AlertDialog.Root open={confirmationStage !== null} onOpenChange={(open) => { if (!open) setConfirmationStage(null); }}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[2px]" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl focus:outline-none">
            <div className="flex items-start gap-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-amber-50 text-amber-700" aria-hidden="true">!</span>
              <div>
                <AlertDialog.Title className="text-lg font-semibold text-slate-900">{confirmationStage === "company_fit" ? "Start company-fit scoring?" : "Start title-fit scoring?"}</AlertDialog.Title>
                <AlertDialog.Description className="mt-2 text-sm leading-6 text-slate-600">
                  {confirmationStage === "company_fit"
                    ? "Company names, domains, and available company facts will be sent to your configured LLM provider in batches of up to 20."
                    : "Job titles and the title-fit prompt will be sent to your configured LLM provider in batches of up to 20. Contact names and email addresses are not sent."}
                </AlertDialog.Description>
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">This may incur provider charges. You can pause the job while it runs.</p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel className="rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</AlertDialog.Cancel>
              <AlertDialog.Action
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                onClick={() => {
                  const stage = confirmationStage;
                  setConfirmationStage(null);
                  if (stage === "company_fit") void startCompanyFit();
                  if (stage === "title_fit") void startTitleFit();
                }}
              >
                {confirmationStage === "company_fit" ? "Start company fit" : "Start title fit"}
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </main>
  );
}

function Metric({ label, value, caption }: { label: string; value: string; caption: string }) {
  return <article className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition-shadow duration-150 hover:border-slate-300 hover:shadow-md"><p className="text-sm font-medium text-slate-500">{label}</p><p className="mt-3 text-3xl font-semibold tracking-tight tabular-nums">{value}</p><p className="mt-1 text-xs text-slate-400">{caption}</p></article>;
}

function Status({ value }: { value: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold capitalize ring-1 ring-inset ${statusStyle[value] ?? "bg-slate-100 text-slate-600 ring-slate-200"}`}><span className={`size-1.5 rounded-full ${value === "completed" ? "bg-emerald-500" : value === "failed" ? "bg-rose-500" : value === "running" || value === "processing" ? "animate-pulse bg-blue-500" : "bg-amber-500"}`} />{prettyStatus(value)}</span>;
}

function FitBadge({ value }: { value: string }) {
  const styles: Record<string, string> = {
    fit: "bg-emerald-50 text-emerald-700",
    no_fit: "bg-rose-50 text-rose-700",
    pending: "bg-slate-100 text-slate-600",
    dropped: "bg-amber-50 text-amber-700",
  };
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ring-black/5 ${styles[value] ?? "bg-slate-100 text-slate-500"}`}>{prettyStatus(value)}</span>;
}

function FileField({ title, description, accept, file, onChange }: { title: string; description: string; accept: string; file: File | null; onChange: (file: File | null) => void }) {
  return <label className="block cursor-pointer rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 transition hover:border-indigo-300 hover:bg-indigo-50/40"><span className="flex items-center gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-lg bg-white text-lg text-indigo-600 shadow-sm">↑</span><span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">{title}</span><span className="mt-1 block text-xs text-slate-500">{file?.name ?? description}</span></span><span className="ml-auto text-xs font-semibold text-indigo-600">Browse</span></span><input className="sr-only" type="file" accept={accept} onChange={(event) => onChange(event.target.files?.[0] ?? null)} /></label>;
}
