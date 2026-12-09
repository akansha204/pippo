# Preserve valid decisions when a model response is incomplete

## Problem

A company-fit response containing one malformed item could discard valid decisions in the same response.
Company fit retried the batch up to four times; title fit stopped after one incomplete response.
This repeated work and left useful results unsaved when the batch failed.

## Decision

Company fit and title fit now validate each result independently using shared logic.
Unknown IDs are ignored; duplicate IDs and missing or invalid decisions remain unresolved.
The worker saves valid decisions and progress counts in one transaction before requesting only unresolved candidates.
After four incomplete responses, the job fails with saved progress retained; restarting the stage selects pending leads.

```mermaid
flowchart TD
    A[Request pending candidates] --> B[Validate each result]
    B --> C[Save valid decisions and counts together]
    C --> D{Any candidates unresolved?}
    D -->|No| E[Continue to next batch]
    D -->|Yes| F{Response limit reached?}
    F -->|No| A
    F -->|Yes| G[Fail job and retain saved progress]
    G --> H[Restart stage with pending leads]
```

## Verification

Sixteen focused tests passed, covering malformed items, conflicting IDs, missing results, provider errors, paused jobs, and counter replay.
Provider responses and transactions were mocked; this change was not verified against a live provider or PostgreSQL instance.

Implementation: [shared validation and retries](../apps/api/src/fit-results.ts), [worker persistence](../apps/api/src/worker.ts). Commit: `add32cf`.
