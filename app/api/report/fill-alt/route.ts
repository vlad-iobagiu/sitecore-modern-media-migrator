import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { patchReportRows, readReport } from "@/lib/report";
import { getAssetAltText } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PARALLEL = 5;

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// The token expired or was rejected: no point asking for the remaining assets.
const isAuthError = (message: string) => /-> 401\b|Refresh token rejected|Token request failed/i.test(message);

// Fills the alt of the given report rows from their Content Hub asset. Rows that already have an alt are left alone.
async function handlePOST(req: NextRequest) {
  try {
    const { itemIds } = await req.json();
    if (!Array.isArray(itemIds) || itemIds.some((id) => typeof id !== "string")) {
      return NextResponse.json({ error: "itemIds must be a list of item ids." }, { status: 400 });
    }
    const wanted = new Set<string>(itemIds);
    const todo = (await readReport()).filter((r) => wanted.has(r.itemId) && !r.alt && r.assetId);

    const patches: Record<string, Record<string, string>> = {};
    const errors: { itemId: string; error: string }[] = [];
    let missing = 0;
    let stopped = "";

    for (let i = 0; i < todo.length && !stopped; i += PARALLEL) {
      await Promise.all(
        todo.slice(i, i + PARALLEL).map(async (r) => {
          try {
            const alt = await getAssetAltText(r.assetId);
            console.log(`alt for ${r.itemId} (${r.assetId}) = ${alt}`);
            if (!alt) return void missing++;
            // Same image tag, with only its alt attribute changed.
            const html = r.html ? r.html.replace(/\balt="[^"]*"/, `alt="${attr(alt)}"`) : r.html;
            patches[r.itemId] = { alt, ...(html !== undefined ? { html } : {}) };
          } catch (e) {
            const message = (e as Error).message;
            if (isAuthError(message)) stopped = message;
            else errors.push({ itemId: r.itemId, error: message });
          }
        }),
      );
    }

    // Alts found before an auth error are still saved.
    const rows = await patchReportRows(patches);
    return NextResponse.json({ rows, missing, errors, stopped });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
