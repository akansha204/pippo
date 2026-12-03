# Pippo

Pippo is a monorepo starter for a lead qualification application. It contains a Next.js frontend, a separate Hono API running on Node.js, and a Neon/Postgres database foundation. Qualification behavior is intentionally not implemented yet.

## Workspace

```text
apps/
  api/       Hono API, Node server, Drizzle schema and migrations
  web/       Next.js App Router frontend
packages/
  typescript-config/  reserved for reusable TypeScript presets
```

The root pnpm workspace provides scripts for starting both apps, running them individually, building, typechecking, linting, and managing database migrations.

## Stack

- **Frontend:** Next.js App Router, React, TypeScript, Tailwind CSS
- **API:** Hono on Node.js
- **Database:** Neon PostgreSQL with Drizzle ORM and `node-postgres` (`pg`) in the long-running Node API
- **Package manager:** pnpm workspaces

## Batch processing direction

Large CSV work should be submitted to the API as a job and processed in bounded batches outside the request/response lifecycle. The API should return a job identifier promptly; a worker can then persist progress and resume from the last committed batch. This starter only establishes the separate API process and database schema foundation. It does not implement job submission, workers, or qualification logic.

## Requirements

- Node.js 20+
- pnpm 9+
- Neon PostgreSQL database

## Local setup

```bash
pnpm install
cp .env.example .env
neon login
neon link --org-id <org-id> --project-id <project-id> --branch production
neon env pull
pnpm db:generate
pnpm db:migrate
pnpm dev
```

Neon writes the pooled `DATABASE_URL` for API traffic and the direct
`DATABASE_URL_UNPOOLED` for Drizzle migrations. The CLI reads the project and
branch link from `.neon`; `.env` and `.neon` are local-only files and are not
committed.

The frontend runs at <http://localhost:3000>. API liveness is available at
<http://localhost:4000/health>, and the database readiness check is at
<http://localhost:4000/health/database>.

You can run either service separately with `pnpm dev:web` or `pnpm dev:api`. Database commands are available as `pnpm db:generate`, `pnpm db:migrate`, and `pnpm db:studio`.

## Environment

Copy `.env.example` to `.env`, then use `neon env pull` or provide both database
URLs manually. The API reads pooled `DATABASE_URL`; Drizzle migrations prefer
direct `DATABASE_URL_UNPOOLED`. The frontend reads `NEXT_PUBLIC_API_URL`. Do not
commit `.env` or production secrets.
