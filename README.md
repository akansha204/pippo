# Pippo

Pippo is a lead qualification app built with a Next.js dashboard, a separate Node.js/Hono API, and Neon PostgreSQL. The API accepts CSV and ICP PDF uploads, stores campaigns and lead data in Postgres, and queues processing jobs for a background worker. The dashboard shows campaign progress and results, and lets users review prompts and export qualified leads.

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
    Q --> D
    Q --> L[LLM provider for fit scoring]
    W -->|Paginated results and CSV download| A
```

The API and worker run in the Node.js service. The worker processes imports and post-fit checks in database batches, and sends fit-scoring requests in small batches. It saves progress and results in Postgres so jobs can pause, resume, and recover after an API restart. The app accepts CSV files up to 25 MB and ICP PDFs up to 5 MB; CSV rows are streamed through the parser instead of loading the full dataset into web requests.

## Run locally

Requirements: Node.js 20+, pnpm 11.25.0, and a Neon PostgreSQL project.

1. Install dependencies and configure the environment:

   ```bash
   pnpm install
   cp .env.example .env
   ```

2. Fill in `.env` with Neon `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, an LLM API key/model, and a long random `COMPANY_FIT_ACTION_TOKEN`. Keep `.env` local and never commit it.
3. Apply database migrations and start both apps:

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

4. Open <http://localhost:3000>. The dashboard uses the API at <http://localhost:4000>. To run them separately, use `pnpm dev:web` and `pnpm dev:api` in two terminals.

For a Vercel deployment, set `NEXT_PUBLIC_API_URL` to the Railway API URL. Also set `COMPANY_FIT_ACTION_TOKEN` as a server-only Vercel environment variable with the same value configured on Railway (and optionally `TITLE_FIT_ACTION_TOKEN` if using a separate title-fit token). The dashboard sends scoring actions through Next.js server routes, which add the token before forwarding to the API. Do not use a `NEXT_PUBLIC_` prefix for either token.

`pnpm build`, `pnpm typecheck`, and `pnpm lint` check the project.
