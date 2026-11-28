"use client";

// Connects to the Sitecore host with the Marketplace Client SDK (postMessage handshake with window.parent) and
// loads the application context: organization, tenant and the Context IDs of the environment the app was
// installed in. Follows the provider of Sitecore's Marketplace quick start template.

import { type ApplicationContext, ClientSDK } from "@sitecore-marketplace-sdk/client";
import { XMC } from "@sitecore-marketplace-sdk/xmc";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

const ClientSDKContext = createContext<ClientSDK | null>(null);
const AppContextContext = createContext<ApplicationContext | null>(null);

// One handshake per page load, even if React mounts the provider twice (Strict Mode).
let clientPromise: Promise<ClientSDK> | null = null;
const getClient = () => (clientPromise ??= ClientSDK.init({ target: window.parent, modules: [XMC] }));

export function MarketplaceProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<ClientSDK | null>(null);
  const [appContext, setAppContext] = useState<ApplicationContext | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (window.parent === window) throw new Error("The app is not running inside Sitecore.");
        const c = await getClient();
        const res = await c.query("application.context");
        if (!res?.data) throw new Error("Sitecore returned no application context.");
        if (!cancelled) {
          setClient(c);
          setAppContext(res.data);
        }
      } catch (e) {
        clientPromise = null;
        if (!cancelled) setError((e as Error).message || "Error initializing the Marketplace SDK.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <main className="shell">
        <h1>Media uploader</h1>
        <ul className="errors" role="alert">
          <li>Could not connect to Sitecore: {error}</li>
        </ul>
        <p className="lede">
          Open the app from Sitecore (Cloud Portal or SitecoreAI) through one of the extension points it is
          configured for. To run it outside Sitecore, set NEXT_PUBLIC_APP_MODE=standalone.
        </p>
      </main>
    );
  }
  if (!client || !appContext) {
    return (
      <main className="shell">
        <p className="lede" role="status">
          Connecting to Sitecore…
        </p>
      </main>
    );
  }

  return (
    <ClientSDKContext.Provider value={client}>
      <AppContextContext.Provider value={appContext}>{children}</AppContextContext.Provider>
    </ClientSDKContext.Provider>
  );
}

export const useMarketplaceClient = () => {
  const c = useContext(ClientSDKContext);
  if (!c) throw new Error("useMarketplaceClient must be used within MarketplaceProvider");
  return c;
};

export const useAppContext = () => {
  const c = useContext(AppContextContext);
  if (!c) throw new Error("useAppContext must be used within MarketplaceProvider");
  return c;
};

// The Context ID the server-side SitecoreAI calls are scoped to. The quick start template uses the preview
// Context ID of the first resource; NEXT_PUBLIC_SITECORE_RESOURCE_ID picks another one when several are granted.
function resourceOf(ctx: ApplicationContext) {
  const resources = ctx.resourceAccess ?? ctx.resources ?? [];
  const wanted = process.env.NEXT_PUBLIC_SITECORE_RESOURCE_ID;
  return (wanted && resources.find((r) => r.resourceId === wanted)) || resources[0];
}

export function contextIdOf(ctx: ApplicationContext): string | undefined {
  const resource = resourceOf(ctx);
  return resource?.context?.preview || resource?.context?.live || undefined;
}

// The SitecoreAI tenant of the same resource: the Media Library API (.../op/<tenant>/contenthub/api) uses it.
export const tenantIdOf = (ctx: ApplicationContext): string | undefined => resourceOf(ctx)?.tenantId || undefined;
