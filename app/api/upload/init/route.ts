import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { initUpload } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(req: NextRequest) {
  try {
    const { fileName, fileSize } = await req.json();
    if (!fileName || !Number.isInteger(fileSize) || fileSize <= 0) {
      return NextResponse.json({ error: "fileName and a positive fileSize are required." }, { status: 400 });
    }
    return NextResponse.json(await initUpload(fileName, fileSize));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
