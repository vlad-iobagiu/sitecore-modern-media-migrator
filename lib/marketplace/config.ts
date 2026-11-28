// Shared by the browser and the server: which way the app runs.
//
// - "marketplace" (default): loaded by Sitecore inside an extension point iframe. The user signs in with the
//   Sitecore Marketplace custom authorization (Auth0); every API route acts with that user's token.
// - "standalone": the original app, outside Sitecore. API routes use the server-side credentials from .env
//   (refresh token, dev token or automation clients), exactly as before.
//
// NEXT_PUBLIC_* values are inlined into the browser bundle at build time and also readable on the server.

export type AppMode = "marketplace" | "standalone";

export const APP_MODE: AppMode = process.env.NEXT_PUBLIC_APP_MODE === "standalone" ? "standalone" : "marketplace";

export const isMarketplaceMode = () => APP_MODE === "marketplace";

// Headers the browser sends with every API call in marketplace mode.
export const CONTEXT_ID_HEADER = "x-sc-context-id";
// SitecoreAI tenant of the installation: the Media Library (embedded Content Hub) API is addressed by it.
export const TENANT_ID_HEADER = "x-sc-tenant-id";

export const AUTH0_DOMAIN = process.env.NEXT_PUBLIC_AUTH0_DOMAIN || "https://auth.sitecorecloud.io";
export const AUTH0_AUDIENCE = process.env.NEXT_PUBLIC_AUTH0_AUDIENCE || "https://api-webapp.sitecorecloud.io";
export const AUTH0_SCOPE = process.env.NEXT_PUBLIC_AUTH0_SCOPE || "openid profile email offline_access";
