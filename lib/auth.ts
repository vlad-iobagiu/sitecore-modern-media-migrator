// Server-only. Gets user access tokens from a Sitecore Cloud Portal refresh token (the same call app.sitecorecloud.io makes),
// so no short-lived access token has to be copied into .env.
//
// Auth0 rotates refresh tokens: every refresh returns a new one and the old one stops working. The newest one is kept in
// .sc-auth.json; SC_REFRESH_TOKEN in .env is only the initial seed and is picked up again whenever it is changed.

import { promises as fs } from "fs";
import path from "path";

const STORE = path.join(process.cwd(), ".sc-auth.json");

type Stored = { seed: string; refreshToken: string; accessToken?: string; expiresAt?: number };

// Shared through globalThis: Next can load this module once per route bundle, and two parallel refreshes
// with the same rotating token would make Auth0 revoke the whole session.
const g = globalThis as typeof globalThis & { __scAuth?: { state?: Stored; inflight?: Promise<string> } };
const shared = (g.__scAuth ??= {});

export const hasRefreshToken = () => !!process.env.SC_REFRESH_TOKEN;

async function load(seed: string): Promise<Stored> {
  if (shared.state?.seed === seed) return shared.state;
  try {
    const stored: Stored = JSON.parse(await fs.readFile(STORE, "utf8"));
    if (stored.seed === seed) return (shared.state = stored);
  } catch {}
  // No store yet, or a new token was pasted into .env: start from the seed.
  return (shared.state = { seed, refreshToken: seed });
}

async function save(state: Stored) {
  shared.state = state;
  try {
    await fs.writeFile(STORE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.warn("[auth] could not save .sc-auth.json, the rotated refresh token is only kept in memory:", e);
  }
}

async function refresh(state: Stored): Promise<string> {
  const { SC_AUTH_CLIENT_ID, SC_ORGANIZATION_ID, SC_SYSTEM_ID, SC_TENANT_ID } = process.env;
  if (!SC_AUTH_CLIENT_ID || !SC_ORGANIZATION_ID || !SC_TENANT_ID) {
    throw new Error("Set SC_AUTH_CLIENT_ID, SC_ORGANIZATION_ID and SC_TENANT_ID to use SC_REFRESH_TOKEN.");
  }

  const body = new URLSearchParams({
    client_id: SC_AUTH_CLIENT_ID,
    organization_id: SC_ORGANIZATION_ID,
    tenant_id: SC_TENANT_ID,
    redirect_uri: "https://app.sitecorecloud.io",
    grant_type: "refresh_token",
    refresh_token: state.refreshToken,
  });
  if (SC_SYSTEM_ID) body.set("system_id", SC_SYSTEM_ID);

  const res = await fetch("https://auth.sitecorecloud.io/oauth/token", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `Refresh token rejected (${res.status}): ${text}. Paste a fresh refresh token into SC_REFRESH_TOKEN and restart.`,
    );
  }

  const json = JSON.parse(text);
  await save({
    seed: state.seed,
    refreshToken: json.refresh_token ?? state.refreshToken,
    accessToken: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
  });
  return json.access_token;
}

export async function getUserToken(): Promise<string> {
  const seed = process.env.SC_REFRESH_TOKEN;
  if (!seed) throw new Error("SC_REFRESH_TOKEN is not set.");

  const state = await load(seed);
  if (state.accessToken && (state.expiresAt ?? 0) > Date.now() + 60_000) return state.accessToken;

  // One refresh at a time; concurrent callers wait for the same result.
  shared.inflight ??= refresh(state).finally(() => (shared.inflight = undefined));
  return shared.inflight;
}
