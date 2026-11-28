import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { ensurePublicLink } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Creates (or reuses) the downloadOriginal public link of an uploaded asset and returns its URL.
async function handlePOST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: "Invalid asset id." }, { status: 400 });
    }
    const { fileName } = await req.json();
    return NextResponse.json(await ensurePublicLink(id, String(fileName ?? `asset-${id}`)));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
