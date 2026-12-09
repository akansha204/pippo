# Company-fit pending-lead index

The company-fit worker reads the next 10 leads for a campaign with
`company_fit = 'pending'`, `readiness_status = 'ready'`, and no drop reason,
ordered by `source_row`. Previously the planner could scan many completed leads
in source-row order before finding that batch.

Migration `0009_pending_company_batch_index` adds:

```sql
CREATE INDEX leads_pending_company_by_row_idx
ON leads (campaign_id, readiness_status, source_row)
WHERE company_fit = 'pending' AND drop_reason IS NULL;
```

Readiness is an equality filter in the current worker, so it precedes source-row
ordering in the index. Completed and dropped leads do not occupy this index.
PostgreSQL maintains membership as decisions change. Existing pending rows are
indexed when the migration is applied; no campaign reset or new cursor is needed.
An earlier unresolved lead can still be selected when processing resumes.

The migration uses the existing transactional Drizzle migration mechanism.
Creating this ordinary index can block writes to `leads` while it builds. For a
large production table, schedule the migration appropriately. A concurrent index
build would need a separate nontransactional migration mechanism.

## Validation

Run the normal checks from the repository root:

```sh
pnpm --filter @pippo/api test
pnpm typecheck
pnpm lint
```

The optional integration test needs a disposable local PostgreSQL instance and a
role allowed to create databases. It refuses remote hosts and requires the
connection's database name to start with `pippo_index_test`. It creates a uniquely
named database, applies migrations there, and drops only that database on exit.
It never loads `.env` or calls a real model provider.

```sh
cd apps/api
PIPPO_INDEX_TEST_DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:PORT/pippo_index_test' \
  node --import tsx --test test/company-fit-index.integration.test.ts
```

The test checks an upgrade from the pre-index schema, a repeated migration run,
and lead preservation. It records five warm query plans at 0, 18,000, and 34,000
processed leads before and after adding the index, without disabling sequential
scans or forcing an index. It also runs the actual company-fit worker over two
identical sets of 35,788 synthetic leads with deterministic model responses,
asserting identical decisions, counters, and request counts with no duplicate
scoring. Separate fixtures check readiness, drops, campaign isolation, and an
earlier lead returning to pending status.

Timing is diagnostic, not a flaky pass/fail threshold. The test asserts indexed
plans and equivalent behavior. Local database/model simulation timings do not
predict provider latency or production throughput.

### Local measurement, December 10, 2026

PostgreSQL 16, 35,788 synthetic leads per run, simulated model responses:

| Measurement | Before | After |
| --- | ---: | ---: |
| Entire company-fit worker | 89.1 s | 51.0 s |
| Selection with 0 processed (median of 5) | 0.074 ms | 0.072 ms |
| Selection with 18,000 processed (median of 5) | 12.024 ms | 0.199 ms |
| Selection with 34,000 processed (median of 5) | 31.595 ms | 0.235 ms |

Both worker runs made 3,579 model requests and saved exactly 17,894 fit and
17,894 no-fit decisions. Migration reapplication, row preservation, index use at
all checkpoints, and eligibility/retry assertions passed. These are measurements
from one local run; the test does not assert a fixed speedup.

Deploy through the normal migration command only after reviewing **all** pending
migrations: `pnpm db:migrate`. This index depends on the earlier readiness schema
in migration `0007`. To undo only this optimization, drop
`leads_pending_company_by_row_idx` through a new migration and remove its Drizzle
schema definition; do not rewrite an already-applied migration.
