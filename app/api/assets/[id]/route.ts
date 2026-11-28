import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { scGet } from "@/lib/sitecore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!/^[\w-]+$/.test(id)) {
      return NextResponse.json({ error: "Invalid asset id." }, { status: 400 });
    }
    // Assets are entities in Content Hub; the id from finalize (e.g. 37006) is the entity id.
    const asset = await scGet(`/entities/${id}`);
    return NextResponse.json(asset);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const GET = withSitecoreAuth(handleGET);
