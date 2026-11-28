import { NextRequest, NextResponse } from "next/server";
import { withSitecoreAuth } from "@/lib/marketplace/request-auth";
import { finalizeUpload, initUpload, putBlock } from "@/lib/sitecore";
import { blocks, downloadMedia } from "@/lib/xm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BLOCK = 8 * 1024 * 1024; // server to Azure, so not bound by the browser request limit

// Copies one media item: download from the Sitecore AI CM, then the same init -> blocks -> finalize upload.
async function handlePOST(req: NextRequest) {
  try {
    const { itemId, fileName } = await req.json();
    if (typeof itemId !== "string" || typeof fileName !== "string" || !fileName) {
      return NextResponse.json({ error: "itemId and fileName are required." }, { status: 400 });
    }

    const media = await downloadMedia(itemId);
    // init needs the size up front; without a Content-Length, buffer the file to measure it.
    let size = Number(media.headers.get("content-length"));
    let body: ReadableStream<Uint8Array> = media.body!;
    if (!size) {
      const bytes = new Uint8Array(await media.arrayBuffer());
      size = bytes.length;
      body = new Blob([bytes]).stream();
    }
    if (!size) throw new Error("The media item has no content.");

    const { sasUrl, uploadIdentifier } = await initUpload(fileName, size);
    const blockIds: string[] = [];
    for await (const block of blocks(body, BLOCK)) {
      blockIds.push(await putBlock(sasUrl, blockIds.length, block));
    }
    return NextResponse.json(await finalizeUpload(uploadIdentifier, blockIds));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// Marketplace mode: only for the signed-in Sitecore user, whose token the Sitecore calls use.
export const POST = withSitecoreAuth(handlePOST);
