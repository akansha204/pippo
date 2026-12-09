# Pippo

Pippo is a lead qualification app built with a Next.js dashboard, a separate Node.js/Hono API, Neon PostgreSQL, and S3-compatible object storage for source CSVs. Postgres stores campaigns, lead data, and job progress; the worker streams CSVs from object storage and processes rows in batches. The dashboard shows campaign progress and results, and lets users review prompts and export qualified leads.

The public home page introduces the project. Open the campaign workspace at `/app`.

## Architecture

```mermaid
flowchart LR
    U[User] --> W[Next.js dashboard]
    W --> A[Hono API on Node.js]
    W --> P[Next.js scoring proxy]
    P --> A
    A --> D[(Neon PostgreSQL)]
    A --> Q[Background processing worker]
    W -->|Pre-signed CSV upload| O[(S3-compatible object storage)]
    Q -->|Stream source CSV| O
    Q --> D
    Q --> L[LLM provider for fit scoring]
    W -->|Paginated results and CSV download| A
```

The API and worker run in the Node.js service. New CSVs upload directly to private object storage; the API validates them as streams, and the worker parses them incrementally. Imports and post-fit checks use bounded database batches, and fit scoring sends small batches to the LLM provider. Duplicate-email checks query persisted rows for each current batch instead of keeping every email in a process-wide set. Qualified CSV exports are also streamed from paged database reads. Progress and results remain in Postgres so jobs can pause, resume, and recover after an API restart. Older campaigns continue reading their source CSV from the legacy Postgres bytea column. `WORKER_CONCURRENCY` controls concurrent campaign jobs per API process, defaults to `1`, and is capped at `5`; increase it only after checking measured memory and the LLM provider's rate limits. This runs separate campaigns concurrently; one campaign is still processed in sequence. The app accepts CSV files up to 25 MB and ICP PDFs up to 5 MB.

## Run locally

Requirements: Node.js 20+, pnpm 11.25.0, and a Neon PostgreSQL project.

1. Install dependencies and configure the environment:

   ```bash
   pnpm install
   cp .env.example .env
   ```

2. Fill in `.env` with Neon `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, an LLM API key/model, and a long random `COMPANY_FIT_ACTION_TOKEN`. Configure an S3-compatible bucket for CSV uploads with `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, and storage credentials (or the deployment's IAM role). For Cloudflare R2, set `OBJECT_STORAGE_ENDPOINT` to the account endpoint and `OBJECT_STORAGE_REGION=auto`. Configure bucket CORS to allow `PUT` from `WEB_ORIGIN`; expire objects under `staging/csv/` after one day. Keep `.env` local and never commit it.
3. Apply database migrations and start both apps:

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

4. Open <http://localhost:3000>. The dashboard uses the API at <http://localhost:4000>. To run them separately, use `pnpm dev:web` and `pnpm dev:api` in two terminals.

For a Vercel deployment, set `NEXT_PUBLIC_API_URL` to the Railway API URL. Also set `COMPANY_FIT_ACTION_TOKEN` as a server-only Vercel environment variable with the same value configured on Railway (and optionally `TITLE_FIT_ACTION_TOKEN` if using a separate title-fit token). The dashboard sends scoring actions through Next.js server routes, which add the token before forwarding to the API. Do not use a `NEXT_PUBLIC_` prefix for either token.

`pnpm build`, `pnpm typecheck`, and `pnpm lint` check the project.

## Company evidence readiness

After preprocessing, open a campaign's **Overview** and review **Company evidence** before starting company fit:

1. Match source columns to company name/domain, industry, employee count, country, description, and other company facts. Suggestions only use explicit company headers; generic City, State, and Headline columns need human confirmation. Previous fit verdicts are never accepted as evidence.
2. Confirm the evidence fields the ICP requires and the suggested industry, country, and employee bounds. Suggestions are conservative keyword/range extraction, not a complete interpretation of every ICP. The saved prompt and original ICP still apply during scoring.
3. Confirm settings to queue a background evidence scan. It processes 500 raw records at a time, saving coverage and a source-row checkpoint together. Paused scans resume safely; an incomplete or failed scan cannot enable scoring.
4. Review coverage and filter **Evidence: Needs review** to see missing fields. Only leads with a company identity and all required facts are eligible for model calls. Evidence availability does not itself mean the company fits the ICP.

Readiness uses separate `ready` / `needs_review` / `unreviewed` states; missing evidence does not overwrite company/title fit decisions or turn into `no_fit`. Evidence settings lock once scoring starts to avoid mixing interpretations. Legacy campaigns can confirm settings once for their remaining unscored leads while preserving prior decisions. Create a new campaign for different criteria after scoring.

The readiness schema migration must be applied with the normal `pnpm db:migrate` workflow before deploying this version. No new environment variables or model calls are needed for the evidence scan. To run the optional regression against the supplied local CSV, set `READINESS_TEST_CSV` when running the API tests; it is never uploaded by that test.
