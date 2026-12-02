import { type NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { withRequestLogging } from "@/lib/request-logging";

const UPLOAD_DIR = path.join(process.cwd(), "data", "uploads");

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
};

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  const { filename } = await params;
  const safe = path.basename(filename); // prevent path traversal

  try {
    const buf = await readFile(path.join(UPLOAD_DIR, safe));
    const ext = path.extname(safe).toLowerCase();
    return new NextResponse(buf, {
      headers: {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

export const GET = withRequestLogging("/api/uploads/[filename]", handleGet);
