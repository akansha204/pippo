# Company evidence readiness

## Situation

A valid lead CSV can still lack the company facts needed to evaluate an ICP, such as industry or company country.
Pippo previously relied on fixed column names and sent incomplete records to company scoring, where missing evidence could become a `no_fit` decision.
In the supplied CSV, all 35,788 eligible leads lacked recognized industry and company-country evidence required by our sample ICP.

## Solution and decisions

Users now confirm source-column mappings and editable ICP requirements, with sample values to help identify the right columns; previous fit verdicts cannot serve as evidence.
A background scan checks 500 records at a time, saving coverage counts and progress together so an interrupted scan can resume.
Only leads with a company identity and every required fact reach scoring; incomplete records remain `needs_review`, with their missing fields visible, rather than becoming `no_fit`.
Scoring waits for a complete scan, and evidence settings lock once scoring starts to keep decisions consistent; existing fit decisions are preserved.

```mermaid
flowchart TD
    A[Imported CSV] --> B[Confirm column mapping and ICP requirements]
    B --> C[Check evidence in saved batches]
    C --> D{Enough company evidence?}
    D -->|Yes| E[Eligible for company scoring]
    D -->|No| F[Hold for review and show missing fields]
    E --> G[Evaluate fit against the ICP]
```

Enough evidence means a company can be evaluated; it does not mean the company matches the ICP. Domain verification remains a separate final check, described in [Company domain verification](domain-verification.md).
