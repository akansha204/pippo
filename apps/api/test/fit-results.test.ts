import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { collectFitResults, parseFitResults } from "../src/fit-results.js";
import { classifyTitleBatch } from "../src/title-fit.js";

const a = { id: "a", decision: "fit" as const, reason: "Matches" };
const b = { id: "b", decision: "no_fit" as const, reason: "Wrong industry" };
const completion = (results: unknown) => new Response(JSON.stringify({ choices: [{
  finish_reason: "stop", message: { content: JSON.stringify({ results }) },
}] }));
afterEach(() => mock.restoreAll());

test("invalid entries do not discard valid decisions", () => {
  const parsed = parseFitResults(JSON.stringify({ results: [a, null, [], { ...b, decision: "maybe" }, { id: "c" }] }), new Set(["a", "b"]));
  assert.deepEqual(parsed.decisions, [a]);
  assert.deepEqual(parsed.unresolvedIds, ["b"]);
  assert.deepEqual(parsed.issues.map(({ code }) => code), ["invalid_item", "invalid_item", "invalid_decision", "unknown_id"]);
});

test("a conflicting duplicate invalidates that ID regardless of ordering", () => {
  for (const results of [[a, { ...a, decision: "no_fit" }, b], [{ ...a, decision: "no_fit" }, b, a]]) {
    const parsed = parseFitResults(JSON.stringify({ results }), new Set(["a", "b"]));
    assert.deepEqual(parsed.decisions, [b]);
    assert.deepEqual(parsed.unresolvedIds, ["a"]);
  }
});

test("blank reasons and invalid envelopes cannot become fit decisions", () => {
  assert.deepEqual(parseFitResults(JSON.stringify({ results: [{ ...a, reason: " " }, b] }), new Set(["a", "b"])).decisions, [b]);
  for (const content of ["null", "{}", "[]", "broken JSON"]) assert.throws(() => parseFitResults(content, new Set(["a"])));
});

test("commits valid items before requesting only unresolved candidates", async () => {
  const saved: string[] = [];
  const requests: string[][] = [];
  const decisions = await collectFitResults({ label: "Test", candidates: [{ id: "a" }, { id: "b" }],
    request: async (pending) => {
      requests.push(pending.map(({ id }) => id));
      if (requests.length === 2) assert.deepEqual(saved, ["a"]);
      return completion(requests.length === 1 ? [a, null] : [b]);
    },
    onDecisions: async (items) => { saved.push(...items.map(({ id }) => id)); },
  });
  assert.deepEqual(requests, [["a", "b"], ["b"]]);
  assert.deepEqual(decisions, [a, b]);
});

test("partial saves survive invalid JSON and exhausted responses", async () => {
  let requests = 0;
  const saved: string[] = [];
  await assert.rejects(collectFitResults({ label: "Test", candidates: [{ id: "a" }, { id: "b" }],
    request: async () => ++requests === 1 ? completion([a]) : new Response("broken JSON"),
    onDecisions: async (items) => { saved.push(...items.map(({ id }) => id)); },
  }), /1 decisions saved; 1 candidates remain pending/);
  assert.equal(requests, 4);
  assert.deepEqual(saved, ["a"]);
});

test("provider failure does not undo already committed decisions", async () => {
  let calls = 0;
  const saved: string[] = [];
  await assert.rejects(collectFitResults({ label: "Test", candidates: [{ id: "a" }, { id: "b" }],
    request: async () => { if (++calls === 1) return completion([a]); throw new Error("Provider 401"); },
    onDecisions: async (items) => { saved.push(...items.map(({ id }) => id)); },
  }), /Provider 401/);
  assert.deepEqual(saved, ["a"]);
  assert.equal(calls, 2);
});

test("a persistence error stops immediately instead of spending further requests", async () => {
  let calls = 0;
  await assert.rejects(collectFitResults({ label: "Test", candidates: [{ id: "a" }, { id: "b" }],
    request: async () => { calls++; return completion([a]); },
    onDecisions: async () => { throw new Error("Database unavailable"); },
  }), /Database unavailable/);
  assert.equal(calls, 1);
});

test("pause during a response stops further requests", async () => {
  let calls = 0;
  await collectFitResults({ label: "Test", candidates: [{ id: "a" }, { id: "b" }],
    request: async () => { calls++; return completion([a]); }, onDecisions: async () => false,
  });
  assert.equal(calls, 1);
});

test("title scoring retries malformed entries and omits IDs already saved", async () => {
  const requests: string[][] = [];
  const saved: string[] = [];
  mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push(JSON.parse(body.messages[1].content.split("Job titles to evaluate:\n")[1]).map((item: { id: string }) => item.id));
    return completion(requests.length === 1 ? [a, null] : [b]);
  });
  const result = await classifyTitleBatch({ prompt: "Owners", candidates: [{ id: "a", title: "Owner" }, { id: "b", title: "Intern" }],
    apiKey: "test", model: "test", baseUrl: "https://local.invalid", onDecisions: async (items) => { saved.push(...items.map(({ id }) => id)); },
  });
  assert.deepEqual(requests, [["a", "b"], ["b"]]);
  assert.deepEqual(saved, ["a", "b"]);
  assert.deepEqual(result, [a, b]);
});
