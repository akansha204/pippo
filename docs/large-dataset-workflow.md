# Large CSV storage and processing

## Situation

Large CSV uploads and full-list processing can use much more memory than the file size suggests, risking slowdowns or crashes on small servers.
Keeping upload bytes, parsed rows, duplicate-check state, and exports in memory at once makes that pressure worse.

## Implemented approach

- Store new source CSVs in a private S3-compatible bucket (AWS S3 or Cloudflare R2). The API issues a short-lived signed upload URL, so the browser sends the file directly to storage; the API does not buffer the full upload. Older campaigns can still read their source from Postgres.
- Stream CSV rows into the worker and persist imports in bounded database batches. Fit scoring and post-fit checks also work in batches, saving decisions and progress as they go.
- Keep job state in Postgres so progress survives an API restart and unfinished work can resume. Stream qualified-lead exports from paged database reads instead of assembling the whole file in memory.
- Limit concurrent campaign jobs per API process with `WORKER_CONCURRENCY` (default `1`, maximum `5`). Concurrency is across campaigns; each campaign processes its batches in sequence.

```mermaid
flowchart LR
    U[Browser] -->|Short-lived signed URL| A[API]
    U -->|Upload CSV directly| S[(Private S3-compatible bucket)]
    A -->|Save campaign and job state| D[(Postgres)]
    S -->|Stream CSV rows| W[Background worker]
    W -->|Read and write bounded batches| D
    W -->|Small scoring batches| L[LLM provider]
    D -->|Paged results| A
    A -->|Stream CSV export| U
```

**Storage setup:** set `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, and credentials (or use the deployment's IAM role). For R2, also set `OBJECT_STORAGE_ENDPOINT` and use region `auto`. Keep the bucket private and configure CORS for browser `PUT` uploads from `WEB_ORIGIN`.
