import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { apiFetch, setAuthHeadersProvider } from "../lib/client/api-fetch.ts";

const realFetch = globalThis.fetch;
let seen: { url: string; headers: Headers; body?: unknown }[] = [];
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  seen.push({ url, headers: new Headers(init.headers), body: init.body });
  return new Response("{}", { status: 200 });
}) as typeof fetch;

afterEach(() => {
  setAuthHeadersProvider(null);
  seen = [];
});
process.on("exit", () => (globalThis.fetch = realFetch));

test("standalone: plain fetch, no auth headers", async () => {
  await apiFetch("/api/report");
  assert.equal(seen[0].url, "/api/report");
  assert.equal(seen[0].headers.get("authorization"), null);
});

test("marketplace: adds the token and context id, keeps the request's own headers and body", async () => {
  setAuthHeadersProvider(async () => ({ Authorization: "Bearer abc", "x-sc-context-id": "ctx-1" }));
  await apiFetch("/api/upload/chunk", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "x-block-index": "3" },
    body: "bytes",
  });
  const h = seen[0].headers;
  assert.equal(h.get("authorization"), "Bearer abc");
  assert.equal(h.get("x-sc-context-id"), "ctx-1");
  assert.equal(h.get("content-type"), "application/octet-stream");
  assert.equal(h.get("x-block-index"), "3");
  assert.equal(seen[0].body, "bytes");
});

test("a failed token request stops with a message the page treats as an auth error", async () => {
  setAuthHeadersProvider(async () => {
    throw new Error("login_required");
  });
  await assert.rejects(apiFetch("/api/report"), (e: Error) => {
    // Same pattern as isAuthError in app/page.tsx, which stops the run and leaves the rest queued.
    assert.match(e.message, /-> 401\b|Refresh token rejected|Token request failed|has no mms\.upload/i);
    return true;
  });
  assert.equal(seen.length, 0);
});
