import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { readReport, REPORT_FILE, saveReportRow } from "@/lib/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The whole report kept on disk, across all runs.
async function handleGET() {
  try {
    return NextResponse.json({ rows: await readReport(), file: REPORT_FILE });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Adds or updates one item's row; a saved item is never downgraded to Failed.
async function handlePOST(req: NextRequest) {
  try {
    const row = await req.json();
    if (!row || typeof row.itemId !== "string" || !row.itemId || typeof row.status !== "string") {
      return NextResponse.json({ error: "itemId and status are required." }, { status: 400 });
    }
    const clean = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v == null ? "" : String(v)]));
    return NextResponse.json(await saveReportRow(clean));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const GET = withSitecoreAuth(handleGET);
export const POST = withSitecoreAuth(handlePOST);
