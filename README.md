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

The worker saves each lead batch, row errors, counts, and its row checkpoint in one database transaction. A process restart requeues interrupted jobs and resumes after the last committed checkpoint. Pause and resume controls operate at batch boundaries. CSV uploads are limited to 25 MB; ICP PDFs are limited to 5 MB. The CSV is stored in Postgres to keep it available for recovery. Company/title fit scoring is a later phase.

## Phase 3: qualification prompts

After preprocessing, Pippo generates editable company-fit and title-fit prompt templates using the campaign's extracted ICP text. The prompts include the campaign-specific ICP and clear evaluation inputs/output expectations. Users can revise and save either prompt content in the campaign details, or regenerate both prompts from the stored ICP. Prompt generation uses local templates and does not require an LLM credential; model-backed company/title classification is a later phase.

### API endpoints

- `GET /health` and `GET /health/database` — API liveness and database readiness.
- `GET /api/campaigns` — campaign list with the most recent job.
- `POST /api/campaigns` — multipart fields `name`, `csv`, and `icp`; responds `202` with campaign and job.
- `GET /api/campaigns/:id` — campaign, job progress, preprocessing counts, and up to 100 import errors.
- `PATCH /api/campaigns/:id/prompts` — save both edited qualification prompts.
- `POST /api/campaigns/:id/prompts/regenerate` — rebuild both prompts from the stored ICP.
- `POST /api/campaigns/:id/pause` and `/resume` — pause or resume the import.

Use the scripts `pnpm dev:web`, `pnpm dev:api`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm db:generate`, and `pnpm db:migrate` as needed.
