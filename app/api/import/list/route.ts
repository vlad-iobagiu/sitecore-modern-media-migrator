import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { listMedia, MediaItem } from "@/lib/xm";
import { itemKey, savedItemKeys } from "@/lib/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Resolves media library paths (files or folders) to the media items to import.
async function handlePOST(req: NextRequest) {
  try {
    const { paths, recursive } = await req.json();
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === "string")) {
      return NextResponse.json({ error: "paths must be a non-empty array of strings." }, { status: 400 });
    }

    const items = new Map<string, MediaItem>();
    const errors: { path: string; error: string }[] = [];
    for (const path of paths) {
      try {
        for (const item of await listMedia(path, !!recursive)) items.set(item.itemId, item);
      } catch (e) {
        errors.push({ path, error: (e as Error).message });
      }
    }
    // Items the report file has as Uploaded / Already existed were done in an earlier run: leave them out.
    // Read on every call, so the file is the source of truth even if it was edited by hand.
    const saved = await savedItemKeys();
    const found = [...items.values()];
    const remaining = found.filter((m) => !saved.has(itemKey(m.itemId)));
    return NextResponse.json({ items: remaining, errors, skipped: found.length - remaining.length });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
