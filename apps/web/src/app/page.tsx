import Link from "next/link";

export default function Home() {
  return (
    <main className="min-h-screen px-6 py-12 sm:px-10">
      <div className="mx-auto max-w-5xl">
        <header className="mb-12 flex items-center justify-between">
          <Link href="/" className="text-2xl font-bold tracking-tight">pippo<span className="text-indigo-600">.</span></Link>
          <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-500">Lead qualification workspace</span>
        </header>
        <section className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm sm:p-12">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.18em] text-indigo-600">Start a campaign</p>
          <h1 className="max-w-2xl text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">Turn a raw lead list into your next customer list.</h1>
          <p className="mt-5 max-w-xl text-base leading-7 text-slate-600">A workspace for organizing lead qualification campaigns. The app foundation is ready for CSV and ICP workflows.</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <button className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700">Pippo is ready to configure</button>
          </div>
        </section>
        <section className="mt-6 grid gap-4 sm:grid-cols-3">
          {[['01', 'Frontend', 'Next.js application'], ['02', 'API', 'Hono on Node.js'], ['03', 'Database', 'Neon PostgreSQL']].map(([step, title, detail]) => (
            <article key={step} className="rounded-2xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-semibold text-indigo-600">STEP {step}</p>
              <h2 className="mt-3 font-semibold text-slate-900">{title}</h2>
              <p className="mt-1 text-sm text-slate-500">{detail}</p>
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
