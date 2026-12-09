import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { ProviderAuthenticationError, ProviderRateLimitError, requestLlmCompletion } from "../src/llm-request.js";
import { providerRetryState } from "../src/provider-retry.js";

const args = { label: "Company-fit", endpoint: "https://local.invalid/v1/chat/completions", apiKey: "dummy-private-key", body: {} };
afterEach(() => { mock.restoreAll(); mock.timers.reset(); });

for (const status of [401, 403]) {
  test(`provider ${status} stops immediately with actionable, sanitized instructions`, async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      return new Response("dummy-private-key must never be reflected", { status });
    });
    await assert.rejects(requestLlmCompletion(args), (error: unknown) => {
      assert.ok(error instanceof ProviderAuthenticationError);
      assert.match(error.message, /check the server's LLM API key/);
      assert.match(error.message, /Saved decisions are retained/);
      assert.doesNotMatch(error.message, /dummy-private-key/);
      assert.equal(providerRetryState(error, {}), null);
      return true;
    });
    assert.equal(calls, 1);
  });
}

test("a ten-minute quota wait becomes a durable retry without sleeping", async () => {
  const before = Date.now();
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return new Response("", { status: 429, headers: { "Retry-After": "600" } });
  });
  await assert.rejects(requestLlmCompletion(args), (error: unknown) => {
    assert.ok(error instanceof ProviderRateLimitError);
    assert.ok(error.retryAt! >= before + 600_000 && error.retryAt! <= Date.now() + 600_000);
    const retry = providerRetryState(error, { companyFit: 7, companyNoFit: 13 });
    assert.equal(retry?.status, "queued");
    assert.equal(retry?.counts.companyFit, 7);
    assert.equal(retry?.counts.companyNoFit, 13);
    assert.equal(retry?.counts.providerRetryAtMs, error.retryAt);
    return true;
  });
  assert.equal(calls, 1);
});

test("quota waits respect the later exhausted token/request reset", async () => {
  const before = Date.now();
  mock.method(globalThis, "fetch", async () => new Response("", { status: 429, headers: {
    "retry-after": "600", "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "1h",
    "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "5m",
  } }));
  await assert.rejects(requestLlmCompletion(args), (error: unknown) => {
    assert.ok(error instanceof ProviderRateLimitError);
    assert.ok(error.retryAt! >= before + 3_600_000);
    return true;
  });
});

test("short rate limits still retry successfully within the current request", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  mock.method(globalThis, "fetch", async () => ++calls === 1
    ? new Response("", { status: 429, headers: { "retry-after": "1" } })
    : new Response("ok"));
  const result = requestLlmCompletion(args);
  await setImmediate();
  assert.equal(calls, 1);
  mock.timers.tick(1000);
  assert.equal(await (await result).text(), "ok");
  assert.equal(calls, 2);
});

test("quota exhaustion without a reset time gives manual recovery rather than inventing a schedule", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  mock.method(globalThis, "fetch", async () => { calls += 1; return new Response("", { status: 429 }); });
  const result = assert.rejects(requestLlmCompletion(args), (error: unknown) => {
    assert.ok(error instanceof ProviderRateLimitError);
    assert.equal(error.retryAt, null);
    assert.match(error.message, /did not supply a usable reset time/);
    assert.equal(providerRetryState(error, {}), null);
    return true;
  });
  for (let i = 0; i < 5; i += 1) { await setImmediate(); mock.timers.tick(16_000); }
  await result;
  assert.equal(calls, 5);
});
