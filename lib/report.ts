// Server-only. The import report kept on disk across runs, one row per source item (keyed by Sitecore item id).
// Once an item is saved (Uploaded / Already existed) it stays saved: a later failure never overwrites it.

import { promises as fs } from "fs";
import path from "path";

export const REPORT_FILE = path.resolve(process.env.REPORT_FILE ?? path.join(process.cwd(), "data", "media-report.json"));

export type ReportEntry = Record<string, string> & { itemId: string; status: string; updatedAt: string };

const isSaved = (r?: { status?: string }) => r?.status === "Uploaded" || r?.status === "Already existed";

// Writes are queued through globalThis so parallel requests (and route bundles) never interleave on the file.
const g = globalThis as typeof globalThis & { __scReport?: Promise<unknown> };

async function read(): Promise<Record<string, ReportEntry>> {
  try {
    return JSON.parse(await fs.readFile(REPORT_FILE, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read ${REPORT_FILE}: ${(e as Error).message}`);
  }
}

// Write to a temp file, then rename: a crash mid-write never leaves a truncated report.
async function write(all: Record<string, ReportEntry>) {
  await fs.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  const tmp = `${REPORT_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(all, null, 2));
  await fs.rename(tmp, REPORT_FILE);
}

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = (g.__scReport ?? Promise.resolve()).then(task, task);
  g.__scReport = run.catch(() => {});
  return run;
}

export async function readReport(): Promise<ReportEntry[]> {
  return Object.values(await serialized(read));
}

// Item ids compared by their hex digits only: {17B883DB-9A68-...} and 17b883db9a68... are the same item.
export const itemKey = (id: string) => id.replace(/[^0-9a-f]/gi, "").toLowerCase();

// Ids of the items the report already has as Uploaded or Already existed.
export async function savedItemKeys(): Promise<Set<string>> {
  return new Set((await readReport()).filter(isSaved).map((r) => itemKey(r.itemId)));
}

// Merges fields into existing rows (keyed by item id) with a single write; ids not in the report are ignored.
export function patchReportRows(patches: Record<string, Record<string, string>>): Promise<ReportEntry[]> {
  return serialized(async () => {
    const all = await read();
    const updatedAt = new Date().toISOString();
    const changed: ReportEntry[] = [];
    for (const [id, patch] of Object.entries(patches)) {
      if (!all[id]) continue;
      all[id] = { ...all[id], ...patch, itemId: all[id].itemId, status: all[id].status, updatedAt };
      changed.push(all[id]);
    }
    if (changed.length) await write(all);
    return changed;
  });
}

export function saveReportRow(row: Record<string, string>): Promise<ReportEntry> {
  return serialized(async () => {
    const all = await read();
    const prev = all[row.itemId];
    if (isSaved(prev) && !isSaved(row)) return prev;
    const entry: ReportEntry = { ...row, itemId: row.itemId, status: row.status, updatedAt: new Date().toISOString() };
    all[row.itemId] = entry;
    await write(all);
    return entry;
  });
}
