"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/client/api-fetch";
import { isMarketplaceMode } from "@/lib/marketplace/config";

const CHUNK = 3 * 1024 * 1024; // stays under the ~4.5 MB request limit of serverless hosts

type Status = "queued" | "uploading" | "done" | "error";
type Source =
  | { kind: "file"; file: File }
  | ({ kind: "sitecore" } & Pick<MediaItem, "itemId" | "path" | "mimeType" | "alt" | "width" | "height">);
type Item = {
  id: string;
  name: string;
  size: number;
  source: Source;
  status: Status;
  progress: number;
  message?: string;
  values?: Record<string, string>;
  asset?: unknown;
  publicLink?: PublicLink;
  existing?: boolean; // already in Content Hub, so the upload was skipped
};
type PublicLink = { url?: string; status?: string; error?: string };
type MediaItem = {
  itemId: string;
  path: string;
  fileName: string;
  size: number;
  mimeType: string;
  alt: string;
  width: string;
  height: string;
};
type Finalized = { values: Record<string, string>; result: unknown };

async function readError(res: Response) {
  try {
    const j = await res.json();
    return j.error ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.json();
}

async function uploadFile(file: File, onProgress: (pct: number) => void) {
  const init = await postJson<{ sasUrl: string; uploadIdentifier: string }>("/api/upload/init", {
    fileName: file.name,
    fileSize: file.size,
  });

  const total = Math.ceil(file.size / CHUNK);
  const blockIds: string[] = [];

  for (let i = 0; i < total; i++) {
    const slice = file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK));
    const res = await apiFetch("/api/upload/chunk", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-sas-url": encodeURIComponent(init.sasUrl),
        "x-block-index": String(i),
      },
      body: slice,
    });
    if (!res.ok) throw new Error(await readError(res));
    blockIds.push((await res.json()).blockId);
    onProgress(Math.round(((i + 1) / total) * 95));
  }

  return postJson<Finalized>("/api/upload/finalize", {
    uploadIdentifier: init.uploadIdentifier,
    blockIds,
  });
}

// The server downloads the item from Sitecore AI and uploads it in one request, so there is no per-block progress.
async function importItem(itemId: string, fileName: string, onProgress: (pct: number) => void) {
  onProgress(10);
  return postJson<Finalized>("/api/import/item", { itemId, fileName });
}

const assetIdOf = (v: Record<string, string> = {}) =>
  v.asset_id ?? v.assetId ?? v.media_id ?? v.mediaId ?? v.entity_id ?? v.entityId ?? v.id;

// Authoring API ids come without dashes or braces; show them the way Sitecore does: {XXXXXXXX-XXXX-...}
const sitecoreId = (id: string) =>
  /^[0-9a-f]{32}$/i.test(id)
    ? `{${id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5").toUpperCase()}}`
    : id;

type ReportRow = {
  sourcePath: string;
  itemId: string;
  fileName: string;
  assetId: string;
  damId: string;
  damContentType: string;
  mimeType: string;
  alt: string;
  width: string;
  height: string;
  publicUrl: string;
  src: string;
  html: string;
  publicLinkNote: string;
  status: string;
  error: string;
  updatedAt?: string; // set by the report file
};

// A link that is not Completed yet still has its final URL, but serves nothing until the rendition is ready.
const publicLinkNote = (p?: PublicLink) =>
  !p ? "" : p.error ? `Public link failed: ${p.error}` : p.status && p.status !== "Completed" ? p.status : "";

// The value the DAM picker writes to dam-content-type.
const damContentTypeOf = (mime: string) =>
  mime.startsWith("image/") ? "Image" : mime.startsWith("video/") ? "Video" : mime ? "File" : "";

// The asset record from /api/assets/[id]: its top-level identifier is the dam-id, and FileProperties carries the
// file's dimensions once Content Hub has processed it (used when the source item has none).
type FileProps = { properties?: { width?: unknown; height?: unknown } };
type AssetRecord = {
  identifier?: string;
  properties?: { FileProperties?: FileProps; MainFile?: FileProps };
};

// Delivery URL resized by the media transform service, as the DAM picker inserts it into rich text.
function transformedSrc(url: string, contentType: string, mime: string, width: string, height: string) {
  if (!url || contentType !== "Image" || mime === "image/svg+xml" || !width || !height) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}transform=true&format=auto&width=${width}&height=${height}`;
}

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Same markup as an image picked from the DAM in the rich text editor.
function imageTag(r: Pick<ReportRow, "src" | "damId" | "damContentType" | "alt" | "width" | "height">) {
  if (r.damContentType !== "Image" || !r.src) return "";
  return (
    `<image height="${attr(r.height)}" src="${attr(r.src)}" dam-id="${attr(r.damId)}" ` +
    `thumbnailsrc="${attr(r.src)}" width="${attr(r.width)}" dam-content-type="${r.damContentType}" ` +
    `alt="${attr(r.alt)}" />`
  );
}

function reportRow(it: Item): ReportRow | null {
  if (it.source.kind !== "sitecore" || (it.status !== "done" && it.status !== "error")) return null;
  const asset = (it.asset ?? {}) as AssetRecord;
  const file = (asset.properties?.FileProperties ?? asset.properties?.MainFile)?.properties;
  const width = it.source.width || (file?.width != null ? String(file.width) : "");
  const height = it.source.height || (file?.height != null ? String(file.height) : "");
  const damContentType = damContentTypeOf(it.source.mimeType);
  const publicUrl = it.publicLink?.url ?? "";
  const row = {
    sourcePath: it.source.path,
    itemId: sitecoreId(it.source.itemId),
    fileName: it.name,
    assetId: assetIdOf(it.values) ?? "",
    damId: asset.identifier ?? "",
    damContentType,
    mimeType: it.source.mimeType,
    alt: it.source.alt,
    width,
    height,
    publicUrl,
    src: transformedSrc(publicUrl, damContentType, it.source.mimeType, width, height),
    publicLinkNote: publicLinkNote(it.publicLink),
    status: it.status === "error" ? "Failed" : it.existing ? "Already existed" : "Uploaded",
    error: it.message ?? "",
  };
  return { ...row, html: imageTag(row) };
}

const isSaved = (r?: ReportRow) => r?.status === "Uploaded" || r?.status === "Already existed";

// The run stops on these instead of failing every remaining item: the token expired or cannot upload at all.
const isAuthError = (message: string) =>
  /-> 401\b|Refresh token rejected|Token request failed|has no mms\.upload/i.test(message);

function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const CSV_COLUMNS: [string, keyof ReportRow][] = [
  ["Source path", "sourcePath"],
  ["Item ID", "itemId"],
  ["File name", "fileName"],
  ["Asset ID", "assetId"],
  ["DAM ID", "damId"],
  ["DAM content type", "damContentType"],
  ["Mime type", "mimeType"],
  ["Alt", "alt"],
  ["Width", "width"],
  ["Height", "height"],
  ["Public URL", "publicUrl"],
  ["Src (transformed)", "src"],
  ["Image tag", "html"],
  ["Public link status", "publicLinkNote"],
  ["Status", "status"],
  ["Error", "error"],
  ["Updated", "updatedAt"],
];

function downloadCsv(rows: ReportRow[]) {
  const cell = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [CSV_COLUMNS.map(([label]) => label), ...rows.map((r) => CSV_COLUMNS.map(([, key]) => r[key] ?? ""))];
  // The BOM makes Excel read the file as UTF-8.
  const csv = "﻿" + lines.map((l) => l.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `media-import-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Creates (or reuses) the asset's public link; a failure is reported on the row but does not fail the upload.
async function createPublicLink(assetId: string, fileName: string): Promise<PublicLink> {
  try {
    return await postJson<PublicLink>(`/api/assets/${encodeURIComponent(assetId)}/public-link`, { fileName });
  } catch (e) {
    return { error: (e as Error).message };
  }
}

async function uploadOne(
  item: Item,
  opts: { withPublicLink: boolean; skipExisting: boolean },
  onProgress: (pct: number) => void,
) {
  const { withPublicLink } = opts;
  const existingId = opts.skipExisting
    ? (await postJson<{ assetId: string | null }>("/api/assets/find", { fileName: item.name, size: item.size })).assetId
    : null;
  const done: Finalized = existingId
    ? { values: { asset_id: existingId }, result: null }
    : item.source.kind === "file"
      ? await uploadFile(item.source.file, onProgress)
      : await importItem(item.source.itemId, item.name, onProgress);
  onProgress(100);

  // Fetch the full asset record; a failed lookup must not fail the upload itself.
  const assetId = assetIdOf(done.values);
  let asset: unknown;
  if (assetId) {
    try {
      const res = await apiFetch(`/api/assets/${encodeURIComponent(assetId)}`);
      asset = res.ok ? await res.json() : { error: await readError(res) };
    } catch (e) {
      asset = { error: (e as Error).message };
    }
  } else {
    asset = { error: "No asset id in the finalize response, cannot look up the asset." };
  }

  let publicLink: PublicLink | undefined;
  if (withPublicLink) {
    publicLink = assetId
      ? await createPublicLink(assetId, item.name)
      : { error: "No asset id in the finalize response." };
  }
  return { values: done.values, asset, publicLink, existing: !!existingId };
}

// Uploaded asset values survive a page reload. Imported items also keep their source path and id.
const STORAGE_KEY = "sc-uploaded-assets";
function saveAsset(item: Item, values: Record<string, string>) {
  const source =
    item.source.kind === "sitecore" ? { sourcePath: item.source.path, sourceItemId: item.source.itemId } : {};
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    all.push({ fileName: item.name, ...source, ...values, at: new Date().toISOString() });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {}
}

// In Sitecore the token is renewed by signing in again; standalone, by a new token in .env.
const RENEW = isMarketplaceMode() ? "Reload the app to sign in to Sitecore again" : "Renew the token";

const formatSize = (b: number) =>
  b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

export default function Page() {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [paths, setPaths] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [withPublicLinks, setWithPublicLinks] = useState(true);
  const [skipExisting, setSkipExisting] = useState(true);
  // The report file on disk (all runs), keyed by item id.
  const [report, setReport] = useState<Record<string, ReportRow>>({});
  const [reportFile, setReportFile] = useState("");
  const [runNote, setRunNote] = useState("");

  useEffect(() => {
    apiFetch("/api/report")
      .then(async (res) => (res.ok ? res.json() : Promise.reject(new Error(await readError(res)))))
      .then((j: { rows: ReportRow[]; file: string }) => {
        setReport(Object.fromEntries(j.rows.map((r) => [r.itemId, r])));
        setReportFile(j.file);
      })
      .catch((e) => setRunNote(`Could not load the report file: ${(e as Error).message}`));
  }, []);

  async function saveRow(row: ReportRow) {
    try {
      const saved = await postJson<ReportRow>("/api/report", row);
      setReport((prev) => ({ ...prev, [saved.itemId]: saved }));
    } catch (e) {
      setRunNote(`Could not write the report file: ${(e as Error).message}`);
    }
  }
  // Fills empty alts from the Content Hub assets, a batch of rows per request; each batch is saved to the report file.
  const [fillingAlt, setFillingAlt] = useState("");
  async function fillAltText() {
    const ids = Object.values(report)
      .filter((r) => !r.alt && r.assetId)
      .map((r) => r.itemId);
    const BATCH = 25;
    let filled = 0;
    let missing = 0;
    const errors: string[] = [];
    setRunNote("");
    for (let i = 0; i < ids.length; i += BATCH) {
      setFillingAlt(`Filling alt text… ${i} / ${ids.length}`);
      try {
        const res = await postJson<{
          rows: ReportRow[];
          missing: number;
          errors: { itemId: string; error: string }[];
          stopped: string;
        }>("/api/report/fill-alt", { itemIds: ids.slice(i, i + BATCH) });
        setReport((prev) => ({ ...prev, ...Object.fromEntries(res.rows.map((r) => [r.itemId, r])) }));
        filled += res.rows.length;
        missing += res.missing;
        errors.push(...res.errors.map((e) => `${e.itemId}: ${e.error}`));
        if (res.stopped) {
          errors.unshift(`Stopped: ${res.stopped} ${RENEW}, then click Fill alt text again to continue.`);
          break;
        }
      } catch (e) {
        errors.unshift(`Stopped: ${(e as Error).message}`);
        break;
      }
    }
    setFillingAlt("");
    setRunNote(
      `Alt text filled on ${filled} item(s); ${missing} have no alt text in the Media Library either.` +
        (errors.length ? ` ${errors.length} problem(s): ${errors.slice(0, 5).join(" | ")}` : ""),
    );
  }

  const [finding, setFinding] = useState(false);
  const [findErrors, setFindErrors] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const update = (id: string, patch: Partial<Item>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  function addFiles(list: FileList | null) {
    if (!list) return;
    const added: Item[] = Array.from(list)
      .filter((f) => f.size > 0)
      .map((file) => ({
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        source: { kind: "file", file },
        status: "queued",
        progress: 0,
      }));
    setItems((prev) => [...prev, ...added]);
  }

  async function findMedia() {
    const list = paths
      .split("\n")
      .map((p) => p.trim())
      .filter(Boolean);
    if (list.length === 0) return;
    setFinding(true);
    setFindErrors([]);
    try {
      // The server leaves out items the report file has as Uploaded / Already existed.
      const res = await postJson<{ items: MediaItem[]; errors: { path: string; error: string }[]; skipped: number }>(
        "/api/import/list",
        { paths: list, recursive },
      );
      const notes = res.errors.map((e) => `${e.path}: ${e.error}`);
      if (res.skipped) {
        notes.push(`${res.skipped} of ${res.skipped + res.items.length} items are already in the report, skipped.`);
      }
      setFindErrors(notes);
      setItems((prev) => {
        // Imported items finished in this session are in the report now: drop them so only pending work is listed.
        const kept = prev.filter((it) => it.source.kind !== "sitecore" || it.status !== "done");
        const queued = new Set(kept.map((it) => (it.source.kind === "sitecore" ? it.source.itemId : "")));
        const added: Item[] = res.items
          .filter((m) => !queued.has(m.itemId))
          .map((m) => ({
            id: crypto.randomUUID(),
            name: m.fileName,
            size: m.size,
            source: {
              kind: "sitecore",
              itemId: m.itemId,
              path: m.path,
              mimeType: m.mimeType,
              alt: m.alt,
              width: m.width,
              height: m.height,
            },
            status: "queued",
            progress: 0,
          }));
        if (res.items.length === 0 && res.errors.length === 0 && !res.skipped) setFindErrors(["No media items found."]);
        return [...kept, ...added];
      });
    } catch (e) {
      setFindErrors([(e as Error).message]);
    }
    setFinding(false);
  }

  // Random order, so a run cut short by an expiring token does not always retry the same items first.
  // Each finished item goes to the report file straight away; on an auth error the rest stay queued for the next run.
  async function uploadAll() {
    setBusy(true);
    setRunNote("");
    const todo = shuffled(items.filter((i) => i.status === "queued" || i.status === "error"));
    for (const [n, item] of todo.entries()) {
      if (item.source.kind === "sitecore" && isSaved(report[sitecoreId(item.source.itemId)])) {
        update(item.id, { status: "done", progress: 100, existing: true, message: "Already in the report." });
        continue;
      }
      update(item.id, { status: "uploading", progress: 0, message: undefined });
      try {
        const { values, asset, publicLink, existing } = await uploadOne(
          item,
          { withPublicLink: withPublicLinks, skipExisting },
          (progress) => update(item.id, { progress }),
        );
        if (!existing) saveAsset(item, { ...values, ...(publicLink?.url ? { publicUrl: publicLink.url } : {}) });
        const done: Partial<Item> = { status: "done", progress: 100, values, asset, publicLink, existing };
        update(item.id, done);
        const row = reportRow({ ...item, ...done });
        if (row) await saveRow(row);
      } catch (e) {
        const message = (e as Error).message;
        if (isAuthError(message)) {
          update(item.id, { status: "queued", progress: 0, message: undefined });
          setRunNote(
            `Stopped: ${message} ${todo.length - n} item(s) left queued. ` +
              `${RENEW}, then click Upload again to continue.`,
          );
          break;
        }
        update(item.id, { status: "error", message });
        const row = reportRow({ ...item, status: "error", message });
        if (row) await saveRow(row);
      }
    }
    setBusy(false);
  }

  const pending = items.filter((i) => i.status === "queued" || i.status === "error").length;
  const rows = Object.values(report).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return (
    <main className="shell">
      <h1>Media uploader</h1>
      <p className="lede">Files go to your Sitecore AI media library.</p>

      <div
        className={`drop ${dragging ? "drop-active" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        }}
      >
        <p>Drop files here</p>
        <button type="button" className="secondary" onClick={() => input.current?.click()}>
          Choose files
        </button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      <section className="import">
        <h2>Import from Sitecore AI</h2>
        <label htmlFor="paths">Media library paths, one per line (files or folders)</label>
        <textarea
          id="paths"
          rows={4}
          placeholder="/sitecore/media library/Project/Site/Images"
          value={paths}
          onChange={(e) => setPaths(e.target.value)}
        />
        <div className="import-actions">
          <label className="check">
            <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
            Include subfolders
          </label>
          <button type="button" className="secondary" disabled={finding || !paths.trim()} onClick={findMedia}>
            {finding ? "Finding…" : "Find media"}
          </button>
        </div>
        {findErrors.length > 0 && (
          <ul className="errors" role="alert">
            {findErrors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </section>

      {items.length > 0 && (
        <ul className="list">
          {items.map((it) => (
            <li key={it.id} className={`row row-${it.status}`}>
              <div className="meta">
                <span className="name">{it.name}</span>
                <span className="size">{it.size ? formatSize(it.size) : ""}</span>
              </div>
              {it.source.kind === "sitecore" && <span className="source">{it.source.path}</span>}
              <div className="bar" aria-hidden>
                <div style={{ width: `${it.progress}%` }} />
              </div>
              <span className="state" role="status">
                {it.status === "queued" && "Ready"}
                {it.status === "uploading" &&
                  (it.source.kind === "sitecore" ? "Importing…" : `Uploading ${it.progress}%`)}
                {it.status === "done" && (it.existing ? "Already in Content Hub, not uploaded" : "Uploaded")}
                {it.status === "error" && `Failed: ${it.message}`}
              </span>
              {it.publicLink?.url && (
                <a className="public-url" href={it.publicLink.url} target="_blank" rel="noreferrer">
                  {it.publicLink.url}
                </a>
              )}
              {publicLinkNote(it.publicLink) && <span className="public-note">{publicLinkNote(it.publicLink)}</span>}
              {it.status === "done" && (
                <dl className="values">
                  {Object.keys(it.values ?? {}).length === 0 && <dd>No id / path values found in the response.</dd>}
                  {Object.entries(it.values ?? {}).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt> <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {it.status === "done" && it.asset !== undefined && (
                <details open>
                  <summary>Asset properties</summary>
                  <pre style={{ maxHeight: 320, overflow: "auto", fontSize: 12 }}>
                    {JSON.stringify(it.asset, null, 2)}
                  </pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}

      <label className="check public-toggle">
        <input
          type="checkbox"
          checked={withPublicLinks}
          disabled={busy}
          onChange={(e) => setWithPublicLinks(e.target.checked)}
        />
        Create a public link (downloadOriginal) after each upload
      </label>

      <label className="check public-toggle">
        <input
          type="checkbox"
          checked={skipExisting}
          disabled={busy}
          onChange={(e) => setSkipExisting(e.target.checked)}
        />
        Skip files already in Content Hub (same file name and size)
      </label>

      <div className="actions">
        <button type="button" disabled={busy || pending === 0} onClick={uploadAll}>
          {busy ? "Uploading…" : `Upload ${pending} ${pending === 1 ? "item" : "items"}`}
        </button>
        {items.length > 0 && !busy && (
          <button type="button" className="secondary" onClick={() => setItems([])}>
            Clear list
          </button>
        )}
      </div>

      {runNote && (
        <ul className="errors" role="alert">
          <li>{runNote}</li>
        </ul>
      )}

      {rows.length > 0 && (
        <section className="report">
          <div className="report-head">
            <h2>Import report</h2>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={busy || !!fillingAlt || !rows.some((r) => !r.alt && r.assetId)}
                title="Fills empty alts from the asset's alt text in the Media Library"
                onClick={fillAltText}
              >
                {fillingAlt || `Fill alt text (${rows.filter((r) => !r.alt && r.assetId).length})`}
              </button>
              <button type="button" className="secondary" onClick={() => downloadCsv(rows)}>
                Download CSV
              </button>
            </div>
          </div>
          <p className="report-summary">
            All runs, saved in <span className="mono">{reportFile}</span>:{" "}
            {rows.filter((r) => r.status === "Uploaded").length} uploaded,{" "}
            {rows.filter((r) => r.status === "Already existed").length} already existed,{" "}
            {rows.filter((r) => r.status === "Failed").length} failed
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Source path</th>
                  <th>Item ID</th>
                  <th>Asset ID</th>
                  <th>DAM ID</th>
                  <th>Type</th>
                  <th>Size</th>
                  <th>Alt</th>
                  <th>Public URL</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.itemId} className={r.status === "Failed" ? "failed" : undefined}>
                    <td>{r.sourcePath}</td>
                    <td className="mono">{r.itemId}</td>
                    <td className="mono">{r.assetId || "—"}</td>
                    <td className="mono">{r.damId || "—"}</td>
                    <td>{r.damContentType || "—"}</td>
                    <td>{r.width && r.height ? `${r.width}×${r.height}` : "—"}</td>
                    <td>{r.alt || "—"}</td>
                    <td className="url" title={r.publicLinkNote || undefined}>
                      {r.publicUrl ? (
                        <a href={r.publicUrl} target="_blank" rel="noreferrer">
                          {r.publicUrl}
                        </a>
                      ) : (
                        "—"
                      )}
                      {r.publicLinkNote && <span className="public-note">{r.publicLinkNote}</span>}
                    </td>
                    <td title={r.error || undefined}>{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}
