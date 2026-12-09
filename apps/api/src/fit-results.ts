export type FitDecision = { id: string; decision: "fit" | "no_fit"; reason: string };
export type FitIssue = {
  id?: string;
  code: "invalid_item" | "unknown_id" | "duplicate_id" | "invalid_decision" | "missing_reason";
};
export type DecisionSink = (decisions: FitDecision[]) => Promise<boolean | void>;

/** Reject duplicate IDs as a group so item order cannot resolve conflicting results. */
export function parseFitResults(content: string, expectedIds: Set<string>) {
  const parsed: unknown = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { results?: unknown }).results)) {
    throw new Error("response must contain a results array");
  }
  const items = (parsed as { results: unknown[] }).results;
  const occurrences = new Map<string, number>();
  for (const item of items) {
    if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const id = (item as { id: string }).id;
      occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
    }
  }
  const decisions: FitDecision[] = [];
  const issues: FitIssue[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push({ code: "invalid_item" });
      continue;
    }
    const result = item as Record<string, unknown>;
    if (typeof result.id !== "string" || !expectedIds.has(result.id)) {
      issues.push({ code: "unknown_id" });
      continue;
    }
    const id = result.id;
    if (occurrences.get(id)! > 1) issues.push({ id, code: "duplicate_id" });
    else if (result.decision !== "fit" && result.decision !== "no_fit") issues.push({ id, code: "invalid_decision" });
    else if (typeof result.reason !== "string" || !result.reason.trim()) issues.push({ id, code: "missing_reason" });
    else decisions.push({ id, decision: result.decision, reason: result.reason.trim().slice(0, 1000) });
  }
  const resolved = new Set(decisions.map(({ id }) => id));
  return { decisions, unresolvedIds: [...expectedIds].filter((id) => !resolved.has(id)), issues };
}

/** The sink commits each response before another request; DB failures must propagate. */
export async function collectFitResults<T extends { id: string }>(args: {
  label: string;
  candidates: T[];
  request: (pending: T[]) => Promise<Response>;
  onDecisions?: DecisionSink;
}): Promise<FitDecision[]> {
  const decisions = new Map<string, FitDecision>();
  let lastError = "response contains no candidate decisions";
  let finishReason: string | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const pending = args.candidates.filter(({ id }) => !decisions.has(id));
    if (!pending.length) return args.candidates.map(({ id }) => decisions.get(id)!);
    // Provider errors stop requests immediately. Earlier sink commits remain durable.
    const response = await args.request(pending);
    let valid: FitDecision[];
    try {
      const payload = await response.json() as {
        choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
      };
      const choice = payload?.choices?.[0];
      finishReason = typeof choice?.finish_reason === "string" && /^[a-z_]{1,30}$/.test(choice.finish_reason)
        ? choice.finish_reason : null;
      const content = choice?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        lastError = "response is empty";
        continue;
      }
      const parsed = parseFitResults(content, new Set(pending.map(({ id }) => id)));
      valid = parsed.decisions;
      lastError = parsed.issues.length ? `invalid items: ${[...new Set(parsed.issues.map(({ code }) => code))].join(", ")}`
        : "response omitted candidate decisions";
    } catch (error) {
      lastError = error instanceof SyntaxError ? "response is not valid JSON" : "response could not be read or validated";
      continue;
    }
    if (valid.length && args.onDecisions && await args.onDecisions(valid) === false) {
      return [...decisions.values()]; // Job was paused/stopped; do not request more work.
    }
    for (const decision of valid) decisions.set(decision.id, decision);
  }
  if (decisions.size === args.candidates.length) return args.candidates.map(({ id }) => decisions.get(id)!);
  const saved = args.onDecisions ? ` ${decisions.size} decisions saved; ${args.candidates.length - decisions.size} candidates remain pending. Retry this stage to continue.` : "";
  throw new Error(`${args.label} model classified ${decisions.size} of ${args.candidates.length} candidates after 4 responses${finishReason ? `; finish_reason: ${finishReason}` : ""}; last response: ${lastError}.${saved}`);
}
