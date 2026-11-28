"use client";

// Marketplace custom authorization: signs the user in with Sitecore's Auth0 tenant for this Marketplace app and
// gets Sitecore user access tokens, which the API routes use for their server-side Sitecore calls.
// Follows the auth provider of Sitecore's Marketplace quick start template (quickstart-with-custom-auth).

import { Auth0Provider, useAuth0, withAuthenticationRequired } from "@auth0/auth0-react";
import { type ReactNode, useEffect, useState } from "react";
import { setAuthHeadersProvider } from "@/lib/client/api-fetch";
import { AUTH0_AUDIENCE, AUTH0_DOMAIN, AUTH0_SCOPE, CONTEXT_ID_HEADER, TENANT_ID_HEADER } from "@/lib/marketplace/config";
import { contextIdOf, tenantIdOf, useAppContext } from "./marketplace";

type SitecoreAuthParams = { organization_id: string; tenant_id: string };

function useSitecoreAuthParams(): SitecoreAuthParams | null {
  const ctx = useAppContext();
  const search = new URLSearchParams(window.location.search);
  const organizationId = ctx.organizationId || search.get("organizationId");
  const tenantId =
    ctx.MarketplaceAppTenantId ||
    (typeof ctx.marketplaceAppTenantId === "string" && ctx.marketplaceAppTenantId) ||
    search.get("marketplaceAppTenantId");
  return organizationId && tenantId ? { organization_id: organizationId, tenant_id: tenantId } : null;
}

// Hands the token and Context ID to apiFetch, then renders the app. Registered before the page mounts, so even
// the page's first request (the report) is authenticated.
function ApiAuthBridge({ params, children }: { params: SitecoreAuthParams; children: ReactNode }) {
  const { getAccessTokenSilently } = useAuth0();
  const ctx = useAppContext();
  const contextId = contextIdOf(ctx);
  const tenantId = tenantIdOf(ctx);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setAuthHeadersProvider(async () => {
      // Cached by the Auth0 SDK and renewed when it is about to expire.
      const token = await getAccessTokenSilently({ authorizationParams: { ...params } });
      return {
        Authorization: `Bearer ${token}`,
        ...(contextId ? { [CONTEXT_ID_HEADER]: contextId } : {}),
        ...(tenantId ? { [TENANT_ID_HEADER]: tenantId } : {}),
      };
    });
    setReady(true);
    return () => setAuthHeadersProvider(null);
  }, [getAccessTokenSilently, params, contextId, tenantId]);

  if (!contextId) {
    return (
      <main className="shell">
        <ul className="errors" role="alert">
          <li>
            The app has no SitecoreAI resource access. Grant it API access to an environment when installing it in
            the Cloud Portal.
          </li>
        </ul>
      </main>
    );
  }
  return ready ? <>{children}</> : null;
}

const RequireLogin = withAuthenticationRequired(({ children }: { children: ReactNode }) => <>{children}</>, {
  onRedirecting: () => (
    <main className="shell">
      <p className="lede" role="status">
        Signing in to Sitecore…
      </p>
    </main>
  ),
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const params = useSitecoreAuthParams();
  const [stableParams] = useState(params);
  const clientId = process.env.NEXT_PUBLIC_AUTH0_CLIENT_ID;
  const appId = process.env.NEXT_PUBLIC_SITECORE_APP_ID;

  const problem = !stableParams
    ? "No organization or tenant in the Marketplace context. Open the app from Sitecore Marketplace."
    : !clientId || !appId
      ? "NEXT_PUBLIC_AUTH0_CLIENT_ID and NEXT_PUBLIC_SITECORE_APP_ID must be set."
      : "";
  if (problem) {
    return (
      <main className="shell">
        <ul className="errors" role="alert">
          <li>Unable to initialize authentication: {problem}</li>
        </ul>
      </main>
    );
  }

  return (
    <Auth0Provider
      domain={AUTH0_DOMAIN}
      clientId={clientId!}
      authorizationParams={{
        ...stableParams!,
        product_codes: `mkp_${appId}`,
        audience: AUTH0_AUDIENCE,
        redirect_uri: process.env.NEXT_PUBLIC_APP_BASE_URL || window.location.origin,
        scope: AUTH0_SCOPE,
      }}
    >
      <RequireLogin>
        <ApiAuthBridge params={stableParams!}>{children}</ApiAuthBridge>
      </RequireLogin>
    </Auth0Provider>
  );
}
