// Server-only. Verifies a Sitecore Cloud (Auth0) access token: RS256 signature against the issuer's JWKS, expiry,
// issuer, audience and (optionally) the organization. Uses Node's crypto only, so no extra dependency.
//
// Self-contained on purpose (no imports from the app), so it can be unit tested with `node --test`.

import { createPublicKey, createVerify, type JsonWebKey } from "crypto";

export type TokenClaims = Record<string, unknown> & { sub?: string; exp?: number; iss?: string; aud?: string | string[] };

export type VerifyOptions = {
  issuer: string; // e.g. https://auth.sitecorecloud.io/
  audience: string; // e.g. https://api-webapp.sitecorecloud.io
  jwksUrl?: string; // defaults to <issuer>/.well-known/jwks.json
  allowedOrgIds?: string[]; // empty or undefined: any organization
  fetchImpl?: typeof fetch;
  now?: () => number; // ms
  clockSkewSeconds?: number;
};

export class TokenError extends Error {}

type Jwk = JsonWebKey & { kid?: string; kty?: string; use?: string };

const trimSlash = (s: string) => s.replace(/\/+$/, "");

// JWKS per URL, refetched when a token names an unknown key (at most once a minute).
const g = globalThis as typeof globalThis & { __scJwks?: Map<string, { keys: Jwk[]; at: number }> };
const jwksCache = (g.__scJwks ??= new Map<string, { keys: Jwk[]; at: number }>());

async function getKey(kid: string, opts: VerifyOptions): Promise<Jwk> {
  const url = opts.jwksUrl ?? `${trimSlash(opts.issuer)}/.well-known/jwks.json`;
  const now = (opts.now ?? Date.now)();
  let entry = jwksCache.get(url);
  let key = entry?.keys.find((k) => k.kid === kid);
  if (!key && (!entry || now - entry.at > 60_000)) {
    const res = await (opts.fetchImpl ?? fetch)(url, { cache: "no-store" } as RequestInit);
    if (!res.ok) throw new TokenError(`Cannot load the signing keys (${res.status}).`);
    entry = { keys: ((await res.json()) as { keys?: Jwk[] }).keys ?? [], at: now };
    jwksCache.set(url, entry);
    key = entry.keys.find((k) => k.kid === kid);
  }
  if (!key) throw new TokenError("Token signed with an unknown key.");
  return key;
}

function decodePart<T>(part: string): T {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
  } catch {
    throw new TokenError("Malformed token.");
  }
}

// Organization of the token: Auth0 organizations use org_id; Sitecore also uses a namespaced .../org_id claim.
export function orgIdOf(claims: TokenClaims): string | undefined {
  for (const [k, v] of Object.entries(claims)) {
    if ((k === "org_id" || k.endsWith("/org_id")) && typeof v === "string") return v;
  }
  return undefined;
}

export async function verifyAccessToken(token: string, opts: VerifyOptions): Promise<TokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new TokenError("Malformed token.");
  const [h, p, s] = parts;
  const header = decodePart<{ alg?: string; kid?: string }>(h);
  if (header.alg !== "RS256") throw new TokenError(`Unsupported token algorithm ${header.alg}.`);
  if (!header.kid) throw new TokenError("Token has no key id.");

  const jwk = await getKey(header.kid, opts);
  const valid = createVerify("RSA-SHA256")
    .update(`${h}.${p}`)
    .verify(createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
  if (!valid) throw new TokenError("Invalid token signature.");

  const claims = decodePart<TokenClaims>(p);
  const nowSec = (opts.now ?? Date.now)() / 1000;
  const skew = opts.clockSkewSeconds ?? 60;
  if (typeof claims.exp !== "number" || claims.exp + skew < nowSec) throw new TokenError("Token expired.");
  if (typeof claims.nbf === "number" && claims.nbf - skew > nowSec) throw new TokenError("Token not valid yet.");
  if (trimSlash(String(claims.iss ?? "")) !== trimSlash(opts.issuer)) throw new TokenError("Wrong token issuer.");

  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => typeof a === "string" && trimSlash(a) === trimSlash(opts.audience))) {
    throw new TokenError("Wrong token audience.");
  }

  if (opts.allowedOrgIds?.length) {
    const org = orgIdOf(claims);
    if (!org || !opts.allowedOrgIds.includes(org)) throw new TokenError("Token belongs to another organization.");
  }
  return claims;
}
