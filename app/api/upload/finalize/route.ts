import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { finalizeUpload } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: NextRequest) {
  try {
    const { uploadIdentifier, blockIds } = await req.json();
    if (!uploadIdentifier || !Array.isArray(blockIds) || blockIds.length === 0) {
      return NextResponse.json({ error: "uploadIdentifier and blockIds are required." }, { status: 400 });
    }
    return NextResponse.json(await finalizeUpload(uploadIdentifier, blockIds));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
