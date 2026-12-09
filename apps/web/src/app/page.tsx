import Link from "next/link";

const repositoryUrl = "https://github.com/akansha204/pippo";

const steps = [
  {
    number: "01",
    title: "Bring your list and ICP",
    description: "Start with the lead CSV and the customer profile your team is working from.",
  },
  {
    number: "02",
    title: "See the fit, with reasons",
    description: "Review company and role matches with the rationale behind each decision.",
  },
  {
    number: "03",
    title: "Work the ready list",
    description: "Check data quality, review prospects, and export contacts cleared for outreach.",
  },
];

export default function Home() {
  return (
    <main className="overflow-hidden bg-[#fbfaf8] text-slate-900">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-6 py-5 sm:px-10 lg:px-12">
        <Link href="/" className="flex items-center gap-2 text-xl font-bold tracking-tight" aria-label="Pippo home">
          <PippoMark />
          pippo<span className="-ml-2 text-indigo-600">.</span>
        </Link>
        <nav className="hidden items-center gap-8 text-sm font-medium text-slate-600 sm:flex" aria-label="Main navigation">
          <a href="#workflow" className="hover:text-slate-950">How it works</a>
          <a href="#approach" className="hover:text-slate-950">Approach</a>
          <a href={repositoryUrl} target="_blank" rel="noreferrer" className="hover:text-slate-950">Source code ↗</a>
        </nav>
        <Link href="/app" className="rounded-full bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-indigo-700">
          Open workspace <span aria-hidden="true">↗</span>
        </Link>
      </header>

      <section className="mx-auto grid max-w-7xl items-center gap-14 px-6 pb-20 pt-12 sm:px-10 sm:pb-28 sm:pt-20 lg:grid-cols-[1.02fr_0.98fr] lg:gap-12 lg:px-12">
        <div className="relative z-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-800 shadow-sm">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            A lead qualification workspace
          </div>
          <h1 className="mt-7 max-w-2xl text-5xl font-semibold leading-[1.06] tracking-[-0.045em] text-slate-950 sm:text-6xl lg:text-[68px]">
            Know who to reach<span className="text-indigo-600">.</span>
            <span className="mt-2 block text-slate-500">And why they fit.</span>
          </h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-slate-600 sm:text-lg sm:leading-8">
            Pippo turns a lead list and an ideal customer profile into a reviewed, outreach-ready prospect list—with clear company and role match reasons along the way.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/app" className="inline-flex items-center gap-3 rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-600/15 transition hover:-translate-y-0.5 hover:bg-indigo-700">
              Explore the workspace <span aria-hidden="true">→</span>
            </Link>
            <a href={repositoryUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50">
              View the project <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-medium text-slate-500">
            <span>CSV + ICP PDF</span><span className="text-slate-300">/</span>
            <span>Company + role fit</span><span className="text-slate-300">/</span>
            <span>Reviewable results</span>
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[600px] lg:ml-auto">
          <div className="absolute -inset-8 rounded-[40px] bg-gradient-to-br from-indigo-100/80 via-sky-50/70 to-amber-100/60 blur-2xl" />
          <div className="relative rotate-[1deg] rounded-[28px] border border-slate-200/80 bg-white p-3 shadow-[0_30px_90px_-35px_rgba(30,41,59,0.28)] sm:p-4">
            <div className="rounded-[20px] border border-slate-100 bg-[#f8fafc] p-4 sm:p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-600">Workspace preview</p>
                  <h2 className="mt-1 text-lg font-semibold tracking-tight text-slate-900">SaaS operations leaders</h2>
                  <p className="mt-1 text-xs text-slate-500">Example campaign · qualification complete</p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200"><span className="size-1.5 rounded-full bg-emerald-500" />Ready</span>
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2">
                <PreviewMetric label="Processed" value="2,480" />
                <PreviewMetric label="Company fit" value="612" tone="indigo" />
                <PreviewMetric label="Ready" value="184" tone="green" />
              </div>
              <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-900">Jordan Lee</p><p className="mt-0.5 truncate text-xs text-slate-500">VP, Revenue Operations · Northstar Cloud</p></div>
                  <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">Strong fit</span>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <div className="rounded-lg bg-indigo-50/70 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-indigo-700">Company match</p><p className="mt-1 text-[11px] leading-4 text-slate-700">B2B software company in the target size range.</p></div>
                  <div className="rounded-lg bg-slate-50 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Role match</p><p className="mt-1 text-[11px] leading-4 text-slate-700">Owns revenue operations and sales systems.</p></div>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-[10px]">
                  <span className="text-slate-500">Outreach checks</span><span className="font-semibold text-emerald-700">Passed · work email · domain matched</span>
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-900 px-4 py-3 text-white">
                <div><p className="text-xs font-semibold">Next up: review your ready list</p><p className="mt-0.5 text-[10px] text-slate-300">Reasons and data checks stay visible.</p></div>
                <span className="grid size-8 place-items-center rounded-full bg-white/10 text-sm" aria-hidden="true">→</span>
              </div>
              <p className="mt-3 text-center text-[9px] text-slate-400">Illustrative preview · sample values</p>
            </div>
          </div>
          <div className="absolute -bottom-5 -left-3 hidden rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-lg shadow-slate-900/5 sm:block">
            <p className="text-[10px] font-semibold text-slate-500">Saved as work progresses</p><p className="mt-1 text-xs font-semibold text-slate-800">Background batch processing</p>
          </div>
        </div>
      </section>

      <section id="workflow" className="border-y border-slate-200/80 bg-white/70">
        <div className="mx-auto max-w-7xl px-6 py-20 sm:px-10 sm:py-24 lg:px-12">
          <div className="max-w-2xl"><p className="text-xs font-bold uppercase tracking-[0.17em] text-indigo-600">A practical workflow</p><h2 className="mt-3 text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">From raw list to a reasoned shortlist.</h2><p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base">Keep the qualification steps visible, so the list is easier to trust and easier to act on.</p></div>
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {steps.map((step) => <article key={step.number} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-shadow hover:shadow-md"><p className="text-xs font-bold tracking-widest text-indigo-600">{step.number}</p><h3 className="mt-6 text-lg font-semibold tracking-tight text-slate-900">{step.title}</h3><p className="mt-2 text-sm leading-6 text-slate-600">{step.description}</p></article>)}
          </div>
        </div>
      </section>

      <section id="approach" className="mx-auto grid max-w-7xl gap-12 px-6 py-20 sm:px-10 sm:py-24 lg:grid-cols-[0.9fr_1.1fr] lg:px-12">
        <div><p className="text-xs font-bold uppercase tracking-[0.17em] text-indigo-600">Built for useful answers</p><h2 className="mt-3 text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">A fit score should come with a reason.</h2><p className="mt-4 text-sm leading-6 text-slate-600 sm:text-base sm:leading-7">Pippo keeps company fit and job-title fit as separate decisions. Sales teams can inspect both explanations, check email quality, and decide what belongs in an outreach list.</p><Link href="/app" className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-indigo-700 hover:text-indigo-900">See the review flow <span aria-hidden="true">→</span></Link></div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4"><div><p className="text-sm font-semibold text-slate-900">Make the next sales action clear</p><p className="mt-1 text-xs text-slate-500">Review the evidence before adding someone to outreach.</p></div><span className="grid size-9 place-items-center rounded-xl bg-indigo-50 text-indigo-700" aria-hidden="true">✓</span></div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <BenefitCard title="Company fit" detail="Check whether the account matches your ICP." />
            <BenefitCard title="Role fit" detail="See why this person is relevant to the sale." />
            <BenefitCard title="Outreach ready" detail="Catch missing or mismatched contact details." />
          </div>
          <p className="mt-5 rounded-xl bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">Each recommendation includes a reason, so reps can prioritize strong matches and make the final call with context.</p>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 pb-20 sm:px-10 sm:pb-24 lg:px-12">
        <div className="flex flex-col items-start justify-between gap-6 rounded-[28px] bg-slate-900 px-6 py-8 text-white sm:px-10 sm:py-10 md:flex-row md:items-center">
          <div><p className="text-xs font-bold uppercase tracking-[0.17em] text-indigo-300">Take a look</p><h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Explore Pippo or the code behind it.</h2><p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">See how a lead list becomes a shortlist your team can review and act on.</p></div>
          <div className="flex shrink-0 flex-wrap gap-3"><Link href="/app" className="rounded-full bg-white px-5 py-3 text-sm font-semibold text-slate-900 transition hover:bg-indigo-50">Open workspace ↗</Link><a href={repositoryUrl} target="_blank" rel="noreferrer" className="rounded-full border border-white/25 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10">View repository ↗</a></div>
        </div>
      </section>

      <footer className="border-t border-slate-200/80 bg-white/60">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-10 lg:px-12"><span className="font-semibold text-slate-700">pippo<span className="text-indigo-600">.</span></span><span>Lead qualification for people doing the research before the first email.</span><a href={repositoryUrl} target="_blank" rel="noreferrer" className="font-medium hover:text-indigo-700">GitHub ↗</a></div>
      </footer>
    </main>
  );
}

function PreviewMetric({ label, value, tone = "slate" }: { label: string; value: string; tone?: "slate" | "indigo" | "green" }) {
  const styles = { slate: "bg-white text-slate-900", indigo: "bg-indigo-50 text-indigo-900", green: "bg-emerald-50 text-emerald-900" };
  return <div className={`rounded-xl border border-slate-200/70 p-3 ${styles[tone]}`}><p className="text-[9px] font-semibold text-slate-500">{label}</p><p className="mt-1 text-lg font-semibold tracking-tight tabular-nums">{value}</p></div>;
}

function BenefitCard({ title, detail }: { title: string; detail: string }) {
  return <div className="rounded-xl border border-slate-200 p-3"><p className="text-xs font-semibold text-slate-900">{title}</p><p className="mt-2 text-[10px] leading-4 text-slate-500">{detail}</p></div>;
}

function PippoMark() {
  return (
    <span className="grid size-8 place-items-center rounded-xl bg-indigo-600 text-white shadow-sm" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="size-5" fill="none">
        <path d="M6.5 7.5h7M6.5 11.5h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <path d="m13 15.2 2.1 2.1 4.4-4.8" stroke="#a7f3d0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M5 5.5h14v13H5z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" opacity=".8" />
      </svg>
    </span>
  );
}
