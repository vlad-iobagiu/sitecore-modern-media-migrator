import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { test } from "node:test";
import { orgIdOf, TokenError, verifyAccessToken } from "../lib/marketplace/jwt.ts";

const ISSUER = "https://auth.sitecorecloud.io/";
const AUDIENCE = "https://api-webapp.sitecorecloud.io";

const signer = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-key";
const jwk = { ...signer.publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function sign(claims: Record<string, unknown>, opts: { kid?: string; alg?: string; key?: typeof signer.privateKey } = {}) {
  const head = b64({ alg: opts.alg ?? "RS256", typ: "JWT", kid: opts.kid ?? KID });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(opts.key ?? signer.privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

const now = Math.floor(Date.now() / 1000);
const good = {
  iss: ISSUER,
  aud: [AUDIENCE, "https://auth.sitecorecloud.io/userinfo"],
  sub: "auth0|user",
  exp: now + 600,
  "https://auth.sitecorecloud.io/claims/org_id": "org_123",
};

// A fresh JWKS URL per test, so the module's key cache never leaks between tests.
function options(extra: Partial<Parameters<typeof verifyAccessToken>[1]> = {}) {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  }) as typeof fetch;
  return {
    opts: { issuer: ISSUER, audience: AUDIENCE, jwksUrl: `https://jwks.test/${randomUUID()}`, fetchImpl, ...extra },
    calls: () => calls,
  };
}

test("accepts a valid Sitecore token and caches the signing keys", async () => {
  const { opts, calls } = options();
  const claims = await verifyAccessToken(sign(good), opts);
  assert.equal(claims.sub, "auth0|user");
  await verifyAccessToken(sign(good), opts);
  assert.equal(calls(), 1);
});

test("accepts an issuer without the trailing slash", async () => {
  const { opts } = options({ issuer: "https://auth.sitecorecloud.io" });
  await verifyAccessToken(sign(good), opts);
});

test("rejects an expired token", async () => {
  const { opts } = options();
  await assert.rejects(verifyAccessToken(sign({ ...good, exp: now - 3600 }), opts), /expired/);
});

test("rejects a token for another audience", async () => {
  const { opts } = options();
  await assert.rejects(verifyAccessToken(sign({ ...good, aud: "https://other.example" }), opts), /audience/);
});

test("rejects a token from another issuer", async () => {
  const { opts } = options();
  await assert.rejects(verifyAccessToken(sign({ ...good, iss: "https://evil.example/" }), opts), /issuer/);
});

test("rejects a token signed with another key", async () => {
  const { opts } = options();
  await assert.rejects(verifyAccessToken(sign(good, { key: other.privateKey }), opts), /signature/);
});

test("rejects a tampered payload", async () => {
  const { opts } = options();
  const [h, , s] = sign(good).split(".");
  await assert.rejects(verifyAccessToken(`${h}.${b64({ ...good, sub: "someone-else" })}.${s}`, opts), /signature/);
});

test("rejects an unknown key id and alg none", async () => {
  const { opts } = options();
  await assert.rejects(verifyAccessToken(sign(good, { kid: "nope" }), opts), /unknown key/);
  await assert.rejects(verifyAccessToken(sign(good, { alg: "none" }), opts), /algorithm/);
  await assert.rejects(verifyAccessToken("not-a-jwt", opts), TokenError);
});

test("enforces the allowed organizations when configured", async () => {
  await verifyAccessToken(sign(good), options({ allowedOrgIds: ["org_123"] }).opts);
  await assert.rejects(verifyAccessToken(sign(good), options({ allowedOrgIds: ["org_999"] }).opts), /organization/);
  const noOrg = { ...good } as Record<string, unknown>;
  delete noOrg["https://auth.sitecorecloud.io/claims/org_id"];
  await assert.rejects(verifyAccessToken(sign(noOrg), options({ allowedOrgIds: ["org_123"] }).opts), /organization/);
});

test("reads the organization from plain or namespaced claims", () => {
  assert.equal(orgIdOf({ org_id: "org_a" }), "org_a");
  assert.equal(orgIdOf({ "https://auth.sitecorecloud.io/claims/org_id": "org_b" }), "org_b");
  assert.equal(orgIdOf({ sub: "x" }), undefined);
});
