// Server-only helpers for the source Sitecore AI (XM Cloud) instance. Never import this from a client component.
// Media items are listed through the Authoring GraphQL API and their binaries downloaded from the CM media handler.

import { getUserToken, hasRefreshToken } from "./auth";
import { isMarketplaceMode } from "./marketplace/config";
import { requireUserToken } from "./marketplace/request-auth";
import { marketplaceAuthoring } from "./marketplace/xmc";

export const MEDIA_ROOT = "/sitecore/media library";
const MAX_ITEMS = 5000;

function cmUrl(): string {
  const url = process.env.XM_CM_URL;
  if (!url) throw new Error("Set XM_CM_URL to the CM host, e.g. https://xmc-yourproject-env.sitecorecloud.io");
  return url.replace(/\/+$/, "");
}

let cached: { token: string; expiresAt: number } | null = null;

export async function getXmToken(): Promise<string> {
  // Marketplace mode: the signed-in Sitecore user, unless an automation client of the environment is configured.
  if (isMarketplaceMode()) {
    if (!process.env.XM_CLIENT_ID) return requireUserToken();
  }
  // Dev shortcut: token copied from the browser. Without XM-specific credentials the user session of the
  // media side is reused (its token carries the xmcloud.cm scopes).
  else if (process.env.XM_TOKEN) return process.env.XM_TOKEN;
  else if (!process.env.XM_CLIENT_ID) {
    if (hasRefreshToken()) return getUserToken();
    if (process.env.SC_TOKEN) return process.env.SC_TOKEN;
  }

  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const { XM_CLIENT_ID, XM_CLIENT_SECRET } = process.env;
  if (!XM_CLIENT_ID || !XM_CLIENT_SECRET) {
    throw new Error("Set XM_CLIENT_ID and XM_CLIENT_SECRET (or XM_TOKEN for local testing).");
  }

  const res = await fetch("https://auth.sitecorecloud.io/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({
      audience: "https://api.sitecorecloud.io",
      grant_type: "client_credentials",
      client_id: XM_CLIENT_ID,
      client_secret: XM_CLIENT_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`XM token request failed (${res.status}): ${await res.text()}`);

  const json = await res.json();
  cached = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

async function authoring<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  // Marketplace mode: through the Marketplace SDK, for the environment the app is installed in (Context ID).
  if (isMarketplaceMode()) return marketplaceAuthoring<T>(query, variables);

  const res = await fetch(`${cmUrl()}/sitecore/api/authoring/graphql/v1`, {
    method: "POST",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${await getXmToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Authoring API -> ${res.status}: ${text}`);
  const json = JSON.parse(text);
  if (json.errors?.length) throw new Error(`Authoring API: ${json.errors.map((e: any) => e.message).join("; ")}`);
  return json.data as T;
}

type RawItem = {
  itemId: string;
  name: string;
  path: string;
  hasChildren: boolean;
  extension: { value: string } | null;
  mimeType: { value: string } | null;
  size: { value: string } | null;
  alt: { value: string } | null;
  width: { value: string } | null;
  height: { value: string } | null;
};

// Alt, Width and Height only exist on image templates; field() returns null for other media.
const FIELDS = `itemId name path hasChildren
  extension: field(name: "Extension") { value }
  mimeType: field(name: "Mime Type") { value }
  size: field(name: "Size") { value }
  alt: field(name: "Alt") { value }
  width: field(name: "Width") { value }
  height: field(name: "Height") { value }`;

const ITEM_QUERY = `query ($path: String!) {
  item(where: { database: "master", path: $path }) { ${FIELDS} }
}`;

const CHILDREN_QUERY = `query ($path: String!, $after: String) {
  item(where: { database: "master", path: $path }) {
    children(first: 100, after: $after) {
      nodes { ${FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export type MediaItem = {
  itemId: string;
  path: string;
  fileName: string;
  size: number;
  mimeType: string;
  alt: string;
  width: string;
  height: string;
};

// A media item has an Extension; anything without one (Media folder, Node) is treated as a folder.
const isMedia = (i: RawItem) => !!i.extension?.value;

const toMedia = (i: RawItem): MediaItem => ({
  itemId: i.itemId,
  path: i.path,
  fileName: `${i.name}.${i.extension!.value}`,
  size: Number(i.size?.value) || 0,
  mimeType: i.mimeType?.value ?? "",
  alt: i.alt?.value ?? "",
  width: i.width?.value ?? "",
  height: i.height?.value ?? "",
});

async function children(path: string): Promise<RawItem[]> {
  const all: RawItem[] = [];
  let after: string | null = null;
  do {
    const data: any = await authoring(CHILDREN_QUERY, { path, after });
    const conn = data.item?.children;
    if (!conn) break;
    all.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  return all;
}

// Resolves a media library path to the media items under it (or the item itself if it is a file).
export async function listMedia(path: string, recursive: boolean): Promise<MediaItem[]> {
  const normalized = path.trim().replace(/\/+$/, "");
  if (!normalized.toLowerCase().startsWith(MEDIA_ROOT)) {
    throw new Error(`Path must start with "${MEDIA_ROOT}".`);
  }

  const { item } = await authoring<{ item: RawItem | null }>(ITEM_QUERY, { path: normalized });
  if (!item) throw new Error("Item not found.");
  if (isMedia(item)) return [toMedia(item)];

  const found: MediaItem[] = [];
  const folders = [item.path];
  let skipped = 0;
  while (folders.length) {
    for (const child of await children(folders.shift()!)) {
      if (isMedia(child)) found.push(toMedia(child));
      else if (!child.hasChildren) continue;
      else if (recursive) folders.push(child.path);
      else skipped++;
      if (found.length >= MAX_ITEMS) throw new Error(`More than ${MAX_ITEMS} media items, use a narrower path.`);
    }
  }
  if (found.length === 0) {
    throw new Error(
      skipped
        ? `No media files directly in this folder; ${skipped} subfolder(s) skipped, turn on "Include subfolders".`
        : "No media files in this folder or its subfolders.",
    );
  }
  return found;
}

// Downloads the media blob by id: /-/media/<id without dashes>.ashx
export async function downloadMedia(itemId: string): Promise<Response> {
  const id = itemId.replace(/[^0-9a-f]/gi, "");
  if (id.length !== 32) throw new Error("Invalid item id.");

  const res = await fetch(`${cmUrl()}/-/media/${id}.ashx`, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${await getXmToken()}` },
  });
  if (!res.ok || !res.body) throw new Error(`Media download -> ${res.status}: ${await res.text()}`);
  // A login or error page comes back as HTML with 200: never upload that as the asset.
  if ((res.headers.get("content-type") ?? "").startsWith("text/html")) {
    throw new Error("Media download returned an HTML page (login or error) instead of the file.");
  }
  return res;
}

// Re-slices a byte stream into fixed-size blocks (the last one may be shorter).
export async function* blocks(body: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let buf = new Uint8Array(size);
  let len = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let off = 0;
    while (off < value.length) {
      const n = Math.min(size - len, value.length - off);
      buf.set(value.subarray(off, off + n), len);
      len += n;
      off += n;
      if (len === size) {
        yield buf;
        buf = new Uint8Array(size);
        len = 0;
      }
    }
  }
  if (len) yield buf.subarray(0, len);
}
