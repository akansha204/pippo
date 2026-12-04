# Pippo

Pippo is a lead qualification workspace built as a monorepo with a Next.js frontend, a separate Hono API on Node.js, and Neon PostgreSQL.

## Workspace

```text
apps/
  api/       Hono API, background CSV importer, Drizzle schema and migrations
  web/       Next.js App Router dashboard
packages/
  typescript-config/  shared TypeScript presets
```

## Local setup

Requirements: Node.js 20+, pnpm 9+, and a Neon PostgreSQL project.

```bash
pnpm install
cp .env.example .env
neon login
neon link --org-id <org-id> --project-id <project-id> --branch production
neon env pull
pnpm db:migrate
pnpm dev
```

The frontend runs at <http://localhost:3000>; the API runs at <http://localhost:4000>. `DATABASE_URL` is the pooled URL for API traffic; `DATABASE_URL_UNPOOLED` is used for migrations. `.env` and `.neon` are local-only and must not be committed.

## Phase 2: campaign import and preprocessing

Create a campaign in the dashboard with a lead CSV and a text-based ICP PDF. The API extracts ICP text, stores the CSV source durably in Postgres, creates a job, and responds with `202 Accepted`. A background importer parses rows in batches of 100, stores the source row, maps common contact fields, and marks blank, malformed, and duplicate email addresses as dropped. Valid unique-email leads are counted as ready for qualification. CSV parser errors are logged per row and later rows continue when the parser can safely recover.

The worker saves each lead batch, row errors, counts, and its row checkpoint in one database transaction. A process restart requeues interrupted jobs and resumes after the last committed checkpoint. Pause and resume controls operate at batch boundaries. CSV uploads are limited to 25 MB; ICP PDFs are limited to 5 MB. The CSV is stored in Postgres to keep it available for recovery.

## Phase 3: qualification prompts

After preprocessing, Pippo generates editable company-fit and title-fit prompt templates using the campaign's extracted ICP text. The prompts include the campaign-specific ICP and clear evaluation inputs/output expectations. Users can revise and save either prompt content in the campaign details, or regenerate both prompts from the stored ICP. Prompt generation uses local templates and does not require an LLM credential.

## Phase 4: company fit

Configure an OpenAI-compatible chat completions provider in the root `.env` before starting a company-fit job:

```dotenv
LLM_API_KEY=your-provider-key
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=your-chat-model
COMPANY_FIT_ACTION_TOKEN=your-long-random-action-token
```

Generate a token with `openssl rand -hex 32` and place it in `.env`; do not commit it. Enter that token in the campaign's Company fit panel after preprocessing and prompts are ready. Starting a job requires a confirmation because selected company facts are sent to the configured provider and may incur charges. The worker sends company name, domain, and available description, industry, employee count, revenue, location, website, and founded-year fields. It does not send lead names or email addresses. Calls classify at most 20 companies per request, and decisions/reasons are committed to Neon in resumable batches. Aggregate fit, no-fit, and pending counts appear in the campaign panel.

Jobs can be paused and resumed at batch boundaries. A failed job can be retried; already classified rows are retained and only pending rows are sent again. If the API restarts, interrupted jobs are requeued and resume from pending rows. Company-fit reasons are stored per lead in the database.

## Phase 5: title fit

After company fit completes, users can start title-fit scoring for leads whose companies were marked fit. The background worker sends only each job title and the saved title-fit prompt to the configured provider; it does not send contact names or email addresses. Missing titles are marked no-fit without an LLM request. Decisions and reasons are saved to Neon in resumable batches of up to 20. The same `COMPANY_FIT_ACTION_TOKEN` authorizes both user-triggered fit jobs, and the dashboard asks for confirmation before starting title-fit requests.

## Phase 6: post-fit checks and final export

After title fit completes, run post-fit checks from the campaign details. The background worker processes leads in database batches, drops public mailbox addresses (except when the company domain is that same provider) and email domains that do not match the company, and cleans person/company names. Checks are checkpointed per lead so a paused or interrupted job can resume safely. The final list contains only leads that pass both fit stages and all post-fit checks; it is saved in Neon and shown in a paginated table with the saved prompts. Download the full qualified list as CSV from the same panel. CSV cells are escaped and formula-like values are neutralized for spreadsheet safety.

### API endpoints

- `GET /health` and `GET /health/database` — API liveness and database readiness.
- `GET /api/campaigns` — campaign list with the most recent job.
- `POST /api/campaigns` — multipart fields `name`, `csv`, and `icp`; responds `202` with campaign and job.
- `GET /api/campaigns/:id` — campaign, job progress, preprocessing counts, and up to 100 import errors.
- `PATCH /api/campaigns/:id/prompts` — save both edited qualification prompts.
- `POST /api/campaigns/:id/prompts/regenerate` — rebuild both prompts from the stored ICP.
- `POST /api/campaigns/:id/company-fit` — queue company-fit scoring; requires `Authorization: Bearer <COMPANY_FIT_ACTION_TOKEN>`.
- `POST /api/campaigns/:id/title-fit` — queue title-fit scoring for company-fit leads; requires the same bearer token.
- `POST /api/campaigns/:id/post-fit-checks` — queue batched post-fit email/domain checks and name cleaning after title fit.
- `GET /api/campaigns/:id/qualified-leads?limit=25&offset=0` — read a page of the saved final list.
- `GET /api/campaigns/:id/qualified-leads.csv` — download the final qualified list as CSV.
- `POST /api/campaigns/:id/pause` and `/resume` — pause or resume the active campaign job.

Use the scripts `pnpm dev:web`, `pnpm dev:api`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm db:generate`, and `pnpm db:migrate` as needed.
