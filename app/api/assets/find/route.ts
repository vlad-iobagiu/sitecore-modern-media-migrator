import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { findExistingAsset } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Looks for an asset already in Content Hub with the same file name (and size, when known).
async function handlePOST(req: NextRequest) {
  try {
    const { fileName, size } = await req.json();
    if (typeof fileName !== "string" || !fileName) {
      return NextResponse.json({ error: "fileName is required." }, { status: 400 });
    }
    const asset = await findExistingAsset(fileName, Number(size) || undefined);
    return NextResponse.json({ assetId: asset ? String(asset.id) : null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
