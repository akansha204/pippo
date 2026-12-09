# Decision: hold unverifiable company domains for review

## Problem

Pippo treated a missing company domain as a successful email-domain check.
A lead could therefore appear ready for outreach even though the company comparison had never happened.
This affected the test CSV, which had no company-domain column, and made the qualified list look more certain than the evidence supported.

## Solution

Domain checks now record `matched`, `mismatch`, or `unverified`, together with a reason and check time.
Unverified leads stay visible for review and cannot enter the qualified export; export also requires both fit checks and all other data checks to pass.
Users can supply an independently checked company website and recheck the domain without rerunning fit scoring; corrections record their source and update counts and export data.
Existing results require revalidation through a migration and a backfill that supports a dry run before applying changes.

## Implemented flow

```mermaid
flowchart TD
    A[Compare email and company domains] --> B{Usable domain evidence?}
    B -->|No| C[Unverified: hold for review]
    C --> D[User supplies and confirms company website]
    D --> A
    B -->|Yes| E{Domains match under the comparison rules?}
    E -->|No| F[Mismatch: exclude from qualified list]
    E -->|Yes| G{Both fit checks and all other checks pass?}
    G -->|Yes| H[Include in qualified export]
    G -->|No| I[Exclude until remaining checks pass]
```

The comparison follows the assignment's domain-variation rules; it does not verify mailbox delivery or company ownership of a domain.
See [rollout and recheck instructions](domain-verification.md) for the migration procedure.
