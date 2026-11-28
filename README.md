# sc-media-uploader

Next.js (App Router) uploader for Sitecore AI media.

It runs in two modes (`NEXT_PUBLIC_APP_MODE`), with the same UI, routes and business logic:

- **marketplace** (default): a Sitecore Marketplace app (full-stack architecture, custom authorization) loaded by
  Sitecore in an extension point. The user signs in with their Sitecore account, and every API route acts with
  that user's token for the environment the app is installed in. See [Sitecore Marketplace app](#sitecore-marketplace-app).
- **standalone**: the original app outside Sitecore, with server-side credentials from `.env`.

## Run (standalone)
1. `cp .env.example .env.local` and fill it in; set `NEXT_PUBLIC_APP_MODE=standalone`.
2. `npm install`
3. `npm run dev` -> http://localhost:3000

## Flow
Browser -> `/api/upload/init` -> Sitecore `v3.0/upload` (returns an Azure SAS URL)
Browser -> `/api/upload/chunk` (3 MB slices) -> server PUTs each block to Azure
Browser -> `/api/upload/finalize` -> Sitecore `v3.0/upload/finalize`

### Import from Sitecore AI
Browser -> `/api/import/list` -> CM Authoring GraphQL (`/sitecore/api/authoring/graphql/v1`, master db) resolves paths/folders to media items
Browser -> `/api/import/item` (one per item) -> server downloads `CM/-/media/<id>.ashx`, then runs the same init -> blocks (8 MB) -> finalize

With "Skip files already in Content Hub" on, each item first goes to `/api/assets/find`, which queries `M.Asset` by `FileName` (and compares the size when Content Hub has it). A match is not uploaded; its existing asset is used for the public link and the report.

### Report file and resuming
Every finished import is written right away to `data/media-report.json` (or `REPORT_FILE`), keyed by Sitecore item id, across all runs. A saved row (Uploaded / Already existed) is never overwritten by a later failure, and "Find media" does not queue items the file already has as saved.
Items upload in random order. When the token expires (401 / refresh rejected) the run stops and leaves the rest queued: renew the token and click Upload again, or restart and run "Find media" again, and only the missing items are uploaded.

### Fill alt text
"Fill alt text" in the report header goes over the rows with an empty Alt and an asset id (25 per request to `/api/report/fill-alt`), reads each asset from Content Hub and copies its alt text into the row's `alt` and the `alt="…"` of its image tag. Rows that already have an alt are never changed. The alt is taken from the asset's `SC.Asset.AltText` property (falling back to `AltText`, `Alt`, `AlternativeText` or any other `Alt*` / `*.Alt*`) (en-US first for multi-language values); set `ALT_PROPERTY` to name the property explicitly.

Standalone, it needs `XM_CM_URL` plus `XM_CLIENT_ID`/`XM_CLIENT_SECRET` (or a dev token, see `.env`).

The browser never calls Sitecore or Azure directly (their CORS only allows app.sitecorecloud.io). Standalone, it never sees a Bearer token; in marketplace mode it holds only the signed-in user's own Sitecore token, which it sends to the app's API routes.

## Sitecore Marketplace app

### How it fits together
```
Sitecore (Cloud Portal / SitecoreAI)  ── iframe ──>  this app (Next.js)
  │  Client SDK handshake (postMessage): application.context -> organization, tenant, Context IDs
  │  Auth0 sign-in (Sitecore's tenant, custom authorization) -> user access token
  ▼
Browser ── /api/* + Authorization: Bearer <user token> + x-sc-context-id ──> API routes (unchanged logic)
  ├─ token verified (signature, issuer, audience, organization)        lib/marketplace/request-auth.ts
  ├─ Media Library (Content Hub embedded in SitecoreAI): edge-platform /op/<installation tenant>/contenthub/api,
  │  as the user                                                              lib/sitecore.ts
  ├─ Authoring GraphQL: Marketplace SDK experimental_createXMCClient (Context ID) lib/marketplace/xmc.ts
  └─ media binary download: XM_CM_URL /-/media/<id>.ashx (user token or XM_CLIENT_ID)  lib/xm.ts
```
Sitecore-specific code lives in `lib/marketplace/`, `lib/client/api-fetch.ts` and `components/`. The page and the
route handlers only gained `apiFetch(...)` / `withSitecoreAuth(...)`.

### 1. Create the app in the Cloud Portal (Developer Studio)
1. Create a **custom app**.
2. **Extension points**: enable **Standalone** (Cloud Portal) and/or **SitecoreAI full screen**, both on route `/`.
   The app needs a full page, so the context panel, custom field and dashboard widget points don't fit.
3. **API access**: enable SitecoreAI API access (needed for the Context ID and Authoring API).
4. **App URL**: the HTTPS URL of the deployment (or your custom local DNS, below).
5. **Authorization**: custom authorization. Create **client credentials** with application type
   **Single-page app (SPA)**, and register the app URL as callback/allowed origin.
6. Activate the app, then have an organization admin/owner **install** it and select the environment(s).
   Give users access to the app (and SitecoreAI app access).

### 2. Configure
Copy `.env.example`. Marketplace mode needs `NEXT_PUBLIC_SITECORE_APP_ID`, `NEXT_PUBLIC_AUTH0_CLIENT_ID`,
`NEXT_PUBLIC_APP_BASE_URL` and `XM_CM_URL`. `MARKETPLACE_ALLOWED_ORG_IDS` is strongly recommended.
`SC_TENANT_ID` is optional in marketplace mode. The Media Library API is addressed by the SitecoreAI tenant id,
taken from the installation's resource access (`x-sc-tenant-id`).
The refresh-token and dev-token settings are ignored.
`NEXT_PUBLIC_*` values are compiled into the browser bundle, so build once per environment (Dev / QA / Prod),
each with its own `.env.production` or host environment variables.

### 3. Local development
Auth inside an iframe requires HTTPS and a custom DNS name that matches the app URL in Developer Studio:
1. Map e.g. `myapp.local` to 127.0.0.1 in your hosts file.
2. `npm run dev:marketplace -- --hostname myapp.local` (Next.js `--experimental-https` creates a local certificate;
   accept it once in the browser at https://myapp.local:3000).
3. Open the app from the Cloud Portal (https://portal.sitecorecloud.io) through its extension point. Opened
   directly, it shows "Could not connect to Sitecore", by design: Sitecore calls only work inside the extension point.

### 4. Build, test, deploy
- `npm test`: unit tests (token verification, API auth headers), Node's built-in runner.
- `npm run typecheck`, then `npm run build` and `npm start`, or deploy to any Node host (Vercel, Azure App Service, …).
- The routes need the Node runtime and long requests (`maxDuration` up to 300 s for `/api/import/item`).
- The report file must be on persistent, writable storage (`REPORT_FILE`). Serverless file systems are not.
- `next.config.mjs` sends `Content-Security-Policy: frame-ancestors` for the Sitecore hosts. Add more with
  `MARKETPLACE_FRAME_ANCESTORS`.

### Limitations / to verify in your environment
- **Media Library scopes on the Marketplace token.** The Media Library endpoints are undocumented and not covered by the
  Marketplace SDK. The Cloud Portal session the standalone app used has the same issuer and audience
  (`api-webapp.sitecorecloud.io`) and tenant as a Marketplace token. It carries `mms.upload.file:add` (upload),
  `mms.delivery:r` and `xmcloud.cm:*` (CM download). Verify that the Marketplace app's token carries those scopes
  too; that depends on the API access granted to the app. A missing upload scope shows as "has no mms.upload" and
  stops the run. The fallback is `SC_MEDIA_AUTH=client` with an automation client.
- **CM media download with the user token.** Same check for `XM_CM_URL/-/media/<id>.ashx`; if it fails, set `XM_CLIENT_ID`/`XM_CLIENT_SECRET`.
- **One environment per deployment.** The Media Library tenant follows the installation, but `XM_CM_URL` (media
  download) and the report file are per deployment, so deploy once per environment. Restrict access with
  `MARKETPLACE_ALLOWED_ORG_IDS`.
- **Iframe sandbox.** "Download CSV" (blob download) and public links (`target="_blank"`) depend on the sandbox
  permissions Sitecore gives the iframe (`allow-downloads`, `allow-popups`).
- **Upload history in the browser.** `localStorage` (uploaded-assets history) is per browser and may be unavailable in a sandboxed iframe; the
  code already ignores that.
- **Experimental SDK API.** `experimental_createXMCClient` is marked experimental in the SDK (`@sitecore-marketplace-sdk/xmc` 0.6).

## Before deploying
- Standalone: protect the app (SSO, middleware, or network rules), since the API routes act with the client's credentials.
- Marketplace: API routes reject requests without a valid Sitecore user token. Set `MARKETPLACE_ALLOWED_ORG_IDS` so
  only your organization can use the deployment, especially when automation clients (`XM_CLIENT_ID`, `SC_MEDIA_AUTH=client`) are configured.
- These endpoints are the ones the Media UI uses and are not publicly documented.
