// Server-only. Carries the Sitecore user of the current API request (marketplace mode) down to the Sitecore helpers,
// so lib/sitecore.ts and lib/xm.ts keep their signatures: they ask for "the token" and get this user's token.
//
// The browser sends, on every API call:
//   Authorization: Bearer <Sitecore user access token from the Marketplace custom authorization (Auth0)>
//   x-sc-context-id: <Sitecore Context ID of the environment the app is installed in (resourceAccess)>
//
// In standalone mode the wrapper does nothing and the routes behave exactly as before.

import { AsyncLocalStorage } from "async_hooks";
import { NextResponse } from "next/server";
import { AUTH0_AUDIENCE, AUTH0_DOMAIN, CONTEXT_ID_HEADER, isMarketplaceMode, TENANT_ID_HEADER } from "./config";
import { TokenError, verifyAccessToken, type TokenClaims } from "./jwt";

export type RequestAuth = { token: string; contextId?: string; tenantId?: string; claims?: TokenClaims };

const storage = new AsyncLocalStorage<RequestAuth>();

export const currentAuth = (): RequestAuth | undefined => storage.getStore();

// The message contains "-> 401" so the page treats it like any other expired token and stops the run.
export class UnauthorizedError extends Error {
  constructor(reason: string) {
    super(`Sitecore sign-in required -> 401: ${reason}`);
  }
}

export function requireUserToken(): string {
  const auth = currentAuth();
  if (!auth?.token) throw new UnauthorizedError("no Sitecore user token on this request.");
  return auth.token;
}

export function requireContextId(): string {
  const id = currentAuth()?.contextId;
  if (!id) throw new Error(`No Sitecore Context ID on this request (${CONTEXT_ID_HEADER} header).`);
  return id;
}

const list = (v?: string) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

async function authenticate(req: Request): Promise<RequestAuth> {
  const header = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
  if (!token) throw new UnauthorizedError("missing Authorization header.");

  const contextId = req.headers.get(CONTEXT_ID_HEADER)?.trim() || undefined;
  if (contextId && !/^[\w-]{1,128}$/.test(contextId)) throw new UnauthorizedError("invalid Context ID.");

  // Only used with the user's own token, so it can only reach tenants that user has access to anyway.
  const tenantId = req.headers.get(TENANT_ID_HEADER)?.trim() || undefined;
  if (tenantId && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new UnauthorizedError("invalid tenant id.");
  }

  // The token is forwarded to Sitecore (which validates it again), but routes such as the report file or
  // downloads with an automation client act with server-side state: only genuine Sitecore users get in.
  if (process.env.MARKETPLACE_VERIFY_TOKEN === "false") return { token, contextId, tenantId };
  try {
    const claims = await verifyAccessToken(token, {
      issuer: process.env.AUTH0_ISSUER || `${AUTH0_DOMAIN.replace(/\/+$/, "")}/`,
      audience: AUTH0_AUDIENCE,
      allowedOrgIds: list(process.env.MARKETPLACE_ALLOWED_ORG_IDS || process.env.NEXT_PUBLIC_SITECORE_ORGANIZATION_ID),
    });
    return { token, contextId, tenantId, claims };
  } catch (e) {
    if (e instanceof TokenError) throw new UnauthorizedError(e.message);
    throw e;
  }
}

// Wraps a route handler: in marketplace mode it rejects requests without a valid Sitecore user token and runs the
// handler with that user's token available to the Sitecore helpers.
export function withSitecoreAuth<R extends Request, A extends unknown[]>(
  handler: (req: R, ...rest: A) => Promise<Response>,
): (req: R, ...rest: A) => Promise<Response> {
  return async (req, ...rest) => {
    if (!isMarketplaceMode()) return handler(req, ...rest);
    let auth: RequestAuth;
    try {
      auth = await authenticate(req);
    } catch (e) {
      const status = e instanceof UnauthorizedError ? 401 : 500;
      return NextResponse.json({ error: (e as Error).message }, { status });
    }
    return storage.run(auth, () => handler(req, ...rest));
  };
}
