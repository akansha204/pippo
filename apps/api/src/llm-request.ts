const MAX_ATTEMPTS = 5;
const MAX_RETRY_WAIT_MS = 120_000;
const MAX_TOTAL_RETRY_WAIT_MS = 180_000;

export class ProviderAuthenticationError extends Error {
  constructor(label: string, status: number) {
    super(`${label}: the model provider rejected authentication or access (HTTP ${status}). Ask the application owner to check the server's LLM API key, provider URL, and model permissions, then retry this stage. Saved decisions are retained.`);
    this.name = "ProviderAuthenticationError";
  }
}

export class ProviderRateLimitError extends Error {
  readonly retryAt: number | null;

  constructor(label: string, waitMs: number | null) {
    const retryAt = waitMs !== null && Number.isFinite(waitMs) && waitMs >= 0
      && waitMs <= 365 * 24 * 60 * 60 * 1000 ? Date.now() + waitMs : null;
    super(`${label}: the model provider's request or token limit was reached (HTTP 429). ${retryAt !== null
      ? `Processing will retry automatically at ${new Date(retryAt).toISOString()}.`
      : "The provider did not supply a usable reset time. Check the provider's quota, then retry after the limit resets."} Saved decisions are retained.`);
    this.name = "ProviderRateLimitError";
    this.retryAt = retryAt;
  }
}

function durationMs(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let total = 0;
  let offset = 0;
  const parts = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  for (const match of trimmed.matchAll(parts)) {
    if (match.index !== offset) return null;
    const amount = Number(match[1]);
    const unit = match[2];
    total += amount * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : unit === "s" ? 1_000 : 1);
    offset += match[0].length;
  }
  return offset === trimmed.length && Number.isFinite(total) ? total : null;
}

function retryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function waitForRateLimit(response: Response): number | null {
  const retryAfter = retryAfterMs(response.headers.get("retry-after"));
  const tokenRemaining = response.headers.get("x-ratelimit-remaining-tokens");
  const requestRemaining = response.headers.get("x-ratelimit-remaining-requests");
  const tokenReset = tokenRemaining !== null && Number(tokenRemaining) === 0
    ? durationMs(response.headers.get("x-ratelimit-reset-tokens"))
    : null;
  const requestReset = requestRemaining !== null && Number(requestRemaining) === 0
    ? durationMs(response.headers.get("x-ratelimit-reset-requests"))
    : null;
  const waits = [retryAfter, tokenReset, requestReset].filter((value): value is number => value !== null);
  return waits.length ? Math.max(...waits) : null;
}

function providerDiagnostics(response: Response): string {
  const details: string[] = [];
  const retryAfter = response.headers.get("retry-after");
  const tokens = response.headers.get("x-ratelimit-remaining-tokens");
  const requests = response.headers.get("x-ratelimit-remaining-requests");
  if (retryAfter && retryAfter.length < 80) details.push(`retry-after ${retryAfter}`);
  if (tokens && /^\d+$/.test(tokens)) details.push(`${tokens} tokens remaining`);
  if (requests && /^\d+$/.test(requests)) details.push(`${requests} requests remaining`);
  return details.length ? ` (${details.join(", ")})` : "";
}

async function discardResponse(response: Response) {
  try {
    await response.body?.cancel();
  } catch {
    // Discarding an error response must not hide the provider error.
  }
}

/** Retry transient provider responses without replaying a successfully classified batch. */
export async function requestLlmCompletion(args: {
  label: string;
  endpoint: string;
  apiKey: string;
  body: unknown;
}): Promise<Response> {
  let totalWait = 0;
  const body = JSON.stringify(args.body);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(args.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${args.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(60_000),
        body,
      });
    } catch (error) {
      const transient = error instanceof TypeError
        || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
      if (!transient || attempt === MAX_ATTEMPTS) {
        throw new Error(`${args.label} model request failed due to ${transient ? "a network error or timeout" : "a request error"} after ${attempt} attempt${attempt === 1 ? "" : "s"}.`);
      }
      const wait = Math.min(1_000 * 2 ** (attempt - 1), 16_000);
      if (totalWait + wait > MAX_TOTAL_RETRY_WAIT_MS) {
        throw new Error(`${args.label} model request failed due to a network error or timeout; retry budget exceeded.`);
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      totalWait += wait;
      continue;
    }
    if (response.ok) return response;

    if (response.status === 401 || response.status === 403) {
      const status = response.status;
      await discardResponse(response);
      throw new ProviderAuthenticationError(args.label, status);
    }

    if (response.status === 429) {
      const providerWait = waitForRateLimit(response);
      const backoff = Math.min(1_000 * 2 ** (attempt - 1), 16_000);
      const wait = Math.ceil(Math.max(backoff, providerWait ?? 0));
      await discardResponse(response);
      if (attempt === MAX_ATTEMPTS || wait > MAX_RETRY_WAIT_MS || totalWait + wait > MAX_TOTAL_RETRY_WAIT_MS) {
        throw new ProviderRateLimitError(args.label, providerWait);
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      totalWait += wait;
      continue;
    }

    const retryable = response.status >= 500;
    const diagnostics = providerDiagnostics(response);
    const errorPrefix = `${args.label} model request failed with status ${response.status}${diagnostics}`;
    if (!retryable || attempt === MAX_ATTEMPTS) {
      await discardResponse(response);
      throw new Error(`${errorPrefix} after ${attempt} attempt${attempt === 1 ? "" : "s"}.`);
    }

    const backoff = Math.min(1_000 * 2 ** (attempt - 1), 16_000);
    const providerWait = retryAfterMs(response.headers.get("retry-after"));
    const wait = Math.ceil(Math.max(backoff, providerWait ?? 0));
    if (wait > MAX_RETRY_WAIT_MS || totalWait + wait > MAX_TOTAL_RETRY_WAIT_MS) {
      await discardResponse(response);
      throw new Error(`${errorPrefix}; provider retry delay exceeds the retry budget. Re-run the failed stage after the limit resets.`);
    }
    await discardResponse(response);
    await new Promise((resolve) => setTimeout(resolve, wait));
    totalWait += wait;
  }
  throw new Error(`${args.label} model request exhausted retries.`);
}
