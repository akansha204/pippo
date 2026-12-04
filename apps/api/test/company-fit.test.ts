import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { classifyCompanyBatch, type CompanyFitCandidate } from "../src/company-fit.js";

const candidates: CompanyFitCandidate[] = [
  { id: "first", company: "First", domain: "first.example", facts: {} },
  { id: "second", company: "Second", domain: "second.example", facts: {} },
];

const args = {
  prompt: "B2B software companies",
  candidates,
  apiKey: "test-only-key",
  baseUrl: "https://llm.example/v1",
  model: "test-model",
};

const completion = (results: unknown) => new Response(JSON.stringify({
  choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ results }) } }],
}), { status: 200, headers: { "Content-Type": "application/json" } });

afterEach(() => mock.restoreAll());

test("requests only missing candidates after a partial response", async () => {
  const requests: string[][] = [];
  mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const sent = JSON.parse(body.messages[1]!.content.split("Candidate companies:\n")[1]!) as CompanyFitCandidate[];
    requests.push(sent.map(({ id }) => id));
    return completion(requests.length === 1
      ? [{ id: "first", decision: "fit", reason: "Matches the criteria" }]
      : [{ id: "second", decision: "no_fit", reason: "Does not match" }]);
  });

  const decisions = await classifyCompanyBatch(args);
  assert.deepEqual(requests, [["first", "second"], ["second"]]);
  assert.deepEqual(decisions, [
    { id: "first", decision: "fit", reason: "Matches the criteria" },
    { id: "second", decision: "no_fit", reason: "Does not match" },
  ]);
});

test("retries a response with an unknown candidate instead of accepting it", async () => {
  let requests = 0;
  mock.method(globalThis, "fetch", async () => {
    requests += 1;
    return completion(requests === 1
      ? [{ id: "unknown", decision: "fit", reason: "Invalid ID" }]
      : candidates.map(({ id }) => ({ id, decision: "fit", reason: "Matches the criteria" })));
  });

  const decisions = await classifyCompanyBatch(args);
  assert.equal(requests, 2);
  assert.deepEqual(decisions.map(({ id }) => id), ["first", "second"]);
});

test("fails with a count after bounded incomplete responses", async () => {
  let requests = 0;
  mock.method(globalThis, "fetch", async () => {
    requests += 1;
    return completion(requests === 1
      ? [{ id: "first", decision: "fit", reason: "Matches the criteria" }]
      : []);
  });

  await assert.rejects(classifyCompanyBatch(args), /classified 1 of 2 candidates after 4 responses; finish_reason: stop/);
  assert.equal(requests, 4);
});
