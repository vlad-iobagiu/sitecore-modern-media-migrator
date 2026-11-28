import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { putBlock } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Receives one raw chunk from the browser and PUTs it to Azure as a block.
async function handlePOST(req: NextRequest) {
  try {
    const sas = decodeURIComponent(req.headers.get("x-sas-url") ?? "");
    const index = Number(req.headers.get("x-block-index"));
    if (!Number.isInteger(index) || index < 0) {
      return NextResponse.json({ error: "Invalid x-block-index." }, { status: 400 });
    }
    const id = await putBlock(sas, index, await req.arrayBuffer());
    return NextResponse.json({ blockId: id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
