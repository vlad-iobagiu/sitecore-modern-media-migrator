// Server-only helpers. Never import this from a client component.

import { getUserToken, hasRefreshToken } from "./auth";
import { isMarketplaceMode } from "./marketplace/config";
import { currentAuth, requireUserToken } from "./marketplace/request-auth";

let cached: { token: string; expiresAt: number } | null = null;

// Marketplace mode: the Content Hub calls run as the signed-in Sitecore user (SC_MEDIA_AUTH=user, the default),
// or with the SC_CLIENT_ID / SC_CLIENT_SECRET automation client (SC_MEDIA_AUTH=client).
const usesMarketplaceUser = () => isMarketplaceMode() && process.env.SC_MEDIA_AUTH !== "client";

// The Media Library (Content Hub embedded in SitecoreAI) is addressed by the SitecoreAI tenant id. As the signed-in
// user it is the tenant of the installation the app was opened from (falling back to SC_TENANT_ID); with an
// automation client, or standalone, always SC_TENANT_ID.
function tenantId(): string {
  const id = (usesMarketplaceUser() && currentAuth()?.tenantId) || process.env.SC_TENANT_ID;
  if (!id) throw new Error("No SitecoreAI tenant: set SC_TENANT_ID, or open the app from a Sitecore installation.");
  return id;
}

export const apiBase = () =>
  process.env.SC_API_BASE ?? `https://edge-platform.sitecorecloud.io/op/${tenantId()}/contenthub/api`;

// Headers the Marketplace SDK adds to its own Edge Platform calls made with a user token.
const MARKETPLACE_HEADERS = { "sc-resource": "marketplace", "sc-marketplace-auth": "interactive/v1" };

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${await getToken()}` };
  if (usesMarketplaceUser() && process.env.SC_MARKETPLACE_HEADERS !== "false") Object.assign(headers, MARKETPLACE_HEADERS);
  return headers;
}

export async function getToken(): Promise<string> {
  if (usesMarketplaceUser()) return requireUserToken();

  if (!isMarketplaceMode()) {
    // User session from a Cloud Portal refresh token, renewed automatically.
    if (hasRefreshToken()) return getUserToken();

    // Dev shortcut: token copied from the browser (expires after ~15 minutes).
    if (process.env.SC_TOKEN) return process.env.SC_TOKEN;
  }

  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const { SC_CLIENT_ID, SC_CLIENT_SECRET } = process.env;
  if (!SC_CLIENT_ID || !SC_CLIENT_SECRET) {
    throw new Error("Set SC_CLIENT_ID and SC_CLIENT_SECRET (or SC_TOKEN for local testing).");
  }

  const res = await fetch("https://auth.sitecorecloud.io/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({
      audience: "https://api.sitecorecloud.io",
      grant_type: "client_credentials",
      client_id: SC_CLIENT_ID,
      client_secret: SC_CLIENT_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`Token request failed (${res.status}): ${await res.text()}`);

  const json = await res.json();
  cached = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

export async function scPost<T = unknown>(route: string, body: unknown): Promise<T> {
  const res = await fetch(`${apiBase()}${route}`, {
    method: "POST",
    cache: "no-store",
    headers: {
      ...(await authHeaders()),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${route} -> ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export async function scGet<T = unknown>(route: string): Promise<T> {
  const res = await fetch(`${apiBase()}${route}`, {
    cache: "no-store",
    headers: await authHeaders(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${route} -> ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

// Same as scPost, but also returns the response headers (the SAS URL may come back in e.g. Location).
export async function scPostRaw(
  route: string,
  body: unknown,
): Promise<{ body: any; headers: Record<string, string>; status: number }> {
  const res = await fetch(`${apiBase()}${route}`, {
    method: "POST",
    cache: "no-store",
    headers: {
      ...(await authHeaders()),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${route} -> ${res.status}: ${text}`);
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => (headers[k] = v));
  return { body: text ? JSON.parse(text) : {}, headers, status: res.status };
}

// Find the Azure storage URL anywhere in the init response (body or headers).
export function findStorageUrl(response: { body: unknown; headers: Record<string, string> }): string {
  const m = JSON.stringify(response).match(/https:\\?\/\\?\/mms-storage[^"]+/);
  if (!m) {
    throw new Error(
      "No storage URL in the init response. Body: " +
        JSON.stringify(response.body) +
        " | Header names: " +
        Object.keys(response.headers).join(", "),
    );
  }
  return m[0].replace(/\\\//g, "/");
}

// The chunk route receives the SAS URL back from the browser, so only allow Sitecore storage hosts.
export function assertStorageUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^mms-storage[\w-]*\.sitecorecloud\.io$/.test(url.hostname)) {
    throw new Error("Not a Sitecore storage URL.");
  }
  return url;
}

// Base64 of a zero-padded 10-digit counter: 0 -> "MDAwMDAwMDAwMA=="
export const blockId = (index: number) =>
  Buffer.from(String(index).padStart(10, "0")).toString("base64");

// ---- Upload steps, shared by the browser upload routes and the Sitecore AI import ----

export async function initUpload(fileName: string, fileSize: number) {
  const init = await scPostRaw("/v3.0/upload", {
    action: { name: "NewAsset" },
    file_name: fileName,
    file_size: fileSize,
    upload_configuration: { name: "MediaUploadConfiguration" },
  });
  const sasUrl = findStorageUrl(init);
  const uploadIdentifier: string = init.body?.upload_identifier ?? new URL(sasUrl).pathname.split("/").pop();
  return { sasUrl, uploadIdentifier };
}

// PUTs one block to Azure. The SAS signature in the URL is the auth: no Authorization header is sent.
export async function putBlock(sasUrl: string, index: number, body: ArrayBuffer | Uint8Array): Promise<string> {
  const url = assertStorageUrl(sasUrl);
  const id = blockId(index);
  url.searchParams.set("comp", "block");
  url.searchParams.set("blockid", id);

  const put = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      "x-ms-blob-type": "BlockBlob",
      "x-ms-version": "2021-06-08",
      "x-ms-date": new Date().toUTCString(),
    },
    body: body as BodyInit,
  });
  if (put.status !== 201) throw new Error(`Azure returned ${put.status}: ${await put.text()}`);
  return id;
}

const KEYS = ["media_id", "mediaId", "relative_path", "relativePath", "asset_id", "assetId", "entity_id", "entityId", "id"];

// Breadth-first search for the first value of each key anywhere in the response.
function findValues(obj: unknown): Record<string, string> {
  const found: Record<string, string> = {};
  const queue: unknown[] = [obj];
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || typeof cur !== "object") continue;
    const rec = cur as Record<string, unknown>;
    for (const k of KEYS) {
      const v = rec[k];
      if (!(k in found) && (typeof v === "string" || typeof v === "number")) found[k] = String(v);
    }
    queue.push(...Object.values(rec));
  }
  return found;
}

export async function finalizeUpload(uploadIdentifier: string, blockIds: string[]) {
  const result = await scPost("/v3.0/upload/finalize", {
    block_ids: blockIds,
    upload_identifier: uploadIdentifier,
  });
  // The finalize response shape is not documented: look for the new asset's id by common key names.
  console.log("[finalize] response:", JSON.stringify(result));
  return { values: findValues(result), result };
}

// ---- Public links (M.PublicLink entities related to the asset through AssetToPublicLink) ----

type Entity = { id: number; properties?: Record<string, any>; [k: string]: unknown };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The entity's top-level public_link is the anonymous delivery URL, e.g.
// https://media.sitecorecloud.io/api/media/v2/delivery/<tenant>/content/<RelativeUrl>.
// ?v=<VersionHash> is added so an updated file bypasses the public link cache.
function publicUrlOf(link: Entity): string {
  const url = link.public_link;
  if (typeof url !== "string" || !url) return "";
  const version = link.properties?.VersionHash;
  return version ? `${url}${url.includes("?") ? "&" : "?"}v=${version}` : url;
}

const isCompleted = (link: Entity) => String(link.properties?.Status ?? "").toLowerCase() === "completed";

async function findPublicLink(assetId: string, resource: string): Promise<Entity | undefined> {
  const query = `Definition.Name=='M.PublicLink' AND Parent('AssetToPublicLink').id==${assetId}`;
  const res = await scGet<{ items?: Entity[] }>(`/entities/query?query=${encodeURIComponent(query)}&take=100`);
  return res.items?.find(
    (l) =>
      String(l.properties?.Resource ?? "").toLowerCase() === resource.toLowerCase() &&
      l.properties?.IsDisabled !== true,
  );
}

// ---- Alt text ----

// The asset property holding the alt text (SC.Asset.AltText in the Media Library). ALT_PROPERTY overrides it;
// otherwise the other names below, then any property named Alt* or *.Alt*, are tried.
const ALT_CANDIDATES = ["SC.Asset.AltText", "AltText", "Alt", "AlternativeText", "Alt_Text"];

// Multi-language properties come back as { "en-US": "..." }: prefer en-US, then any non-empty value.
function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") {
    const byLang = value as Record<string, unknown>;
    const key = Object.keys(byLang).find((k) => k.toLowerCase() === "en-us");
    for (const v of [key ? byLang[key] : undefined, ...Object.values(byLang)]) {
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return "";
}

export function assetAltText(asset: Entity): string {
  const props = asset.properties ?? {};
  const names = process.env.ALT_PROPERTY
    ? [process.env.ALT_PROPERTY]
    : [...ALT_CANDIDATES, ...Object.keys(props).filter((k) => /(^|\.)alt/i.test(k))];
  for (const name of names) {
    const key = Object.keys(props).find((k) => k.toLowerCase() === name.toLowerCase());
    const text = key ? textOf(props[key]) : "";
    if (text) return text;
  }
  return "";
}

export async function getAssetAltText(assetId: string): Promise<string> {
  return assetAltText(await scGet<Entity>(`/entities/${assetId}`));
}

// ---- Duplicate check ----

// Byte size of the asset's original file, once Content Hub has processed it (FileProperties is filled in async).
function assetFileSize(asset: Entity): number | undefined {
  const props = asset.properties?.FileProperties?.properties ?? asset.properties?.MainFile?.properties;
  const size = Number(props?.filesizebytes ?? props?.filesize_bytes);
  return Number.isFinite(size) && size > 0 ? size : undefined;
}

// An asset with the same file name counts as the same file; when both sizes are known they must match too.
export async function findExistingAsset(fileName: string, size?: number): Promise<Entity | undefined> {
  const name = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const query = `Definition.Name=='M.Asset' AND String('FileName')=='${name}'`;
  const res = await scGet<{ items?: Entity[] }>(`/entities/query?query=${encodeURIComponent(query)}&take=25`);
  const sameName = (res.items ?? []).filter(
    (a) => String(a.properties?.FileName ?? "").toLowerCase() === fileName.toLowerCase(),
  );
  return sameName.find((a) => {
    const existing = assetFileSize(a);
    return !size || !existing || existing === size;
  });
}

// Reuses an active public link of the rendition, or creates one, then waits until it is generated.
export async function ensurePublicLink(assetId: string, fileName: string, resource = "downloadOriginal") {
  let link = await findPublicLink(assetId, resource);
  const reused = !!link;

  if (!link) {
    // The gateway only forwards /entities routes, and hrefs in the body must use Content Hub's own host
    // (e.g. https://xxxx.sitecorecontenthub.cloud/api/...), which the asset's self link gives us.
    const asset = await scGet<{ self?: { href?: string } }>(`/entities/${assetId}`);
    const assetHref = asset.self?.href;
    if (!assetHref) throw new Error("Asset has no self link, cannot reference it.");
    const chApi = assetHref.replace(/\/entities\/\d+$/, "");

    // Random prefix keeps RelativeUrl unique when the same file name is linked more than once.
    const slug = fileName.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "");
    const created = await scPostRaw("/entities", {
      entitydefinition: { href: `${chApi}/entitydefinitions/M.PublicLink` },
      properties: {
        Resource: resource,
        RelativeUrl: `${crypto.randomUUID().slice(0, 8)}-${slug}`,
      },
      relations: {
        AssetToPublicLink: { parents: [{ href: assetHref }] },
      },
    });
    const id = created.body?.id ?? created.headers.location?.split("/").pop();
    if (!id) throw new Error("Public link created, but no id in the response.");
    link = await scGet<Entity>(`/entities/${id}`);
  }

  // Generation is asynchronous: Status goes from Pending to Completed once the rendition is published.
  for (let i = 0; i < 30 && !isCompleted(link); i++) {
    if (/fail/i.test(String(link.properties?.Status ?? ""))) break;
    await sleep(2000);
    link = await scGet<Entity>(`/entities/${link.id}`);
  }

  return {
    publicLinkId: String(link.id),
    status: String(link.properties?.Status ?? "Unknown"),
    url: publicUrlOf(link),
    reused,
  };
}
