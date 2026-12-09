import { ProviderRateLimitError } from "./llm-request.js";
import { sql, type SQLWrapper } from "drizzle-orm";

export function providerRetryDue(countsColumn: SQLWrapper, now = Date.now()) {
  return sql`CASE WHEN jsonb_typeof(${countsColumn}->'providerRetryAtMs') = 'number'
    THEN (${countsColumn}->>'providerRetryAtMs')::numeric ELSE 0 END <= ${now}`;
}

// Store retry scheduling alongside the existing durable job checkpoint. Counts
// remain numeric; this reserved metadata key is never added to campaign totals.
export function providerRetryState(error: unknown, counts: Record<string, number> | null | undefined) {
  if (!(error instanceof ProviderRateLimitError) || error.retryAt === null) return null;
  return {
    status: "queued" as const,
    counts: { ...counts, providerRetryAtMs: error.retryAt },
    errorMessage: error.message.slice(0, 1000),
    updatedAt: new Date(),
  };
}
