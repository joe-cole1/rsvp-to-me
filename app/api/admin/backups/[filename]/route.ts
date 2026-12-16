import { isOrdinaryBackupFilename } from "@/lib/backup";
import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { assertAdmin } from "@/lib/auth-guards";
import { withRequestLogging } from "@/lib/request-logging";

async function handleGet(request: Request, props: { params: Promise<{ filename: string }> }) {
  try {
    await assertAdmin();
  } catch {
    return new NextResponse("Forbidden: Administrator access required", {
      status: 403,
    });
  }

  const { filename } = await props.params;
  const safeFilename = path.basename(filename);
  if (!isOrdinaryBackupFilename(filename)) {
    return new NextResponse("Backup file not found", { status: 404 });
  }
  const filePath = path.join(process.cwd(), "data", "backups", safeFilename);

  let fd: number | undefined;
  let stats: fs.Stats;
  let fileStream: fs.ReadStream;
  try {
    fd = fs.openSync(
      filePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    );
    stats = fs.fstatSync(fd);
    if (!stats.isFile()) throw new Error("Not a backup file");
    fileStream = fs.createReadStream(filePath, { fd });
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    return new NextResponse("Backup file not found", { status: 404 });
  }

  // Convert Node.js ReadStream to Web ReadableStream for standard Response usage
  const webStream = new ReadableStream({
    start(controller) {
      fileStream.on("data", (chunk) => controller.enqueue(chunk));
      fileStream.on("end", () => controller.close());
      fileStream.on("error", (err) => controller.error(err));
    },
    cancel() {
      fileStream.destroy();
    },
  });

  return new Response(webStream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Content-Length": stats.size.toString(),
    },
  });
}

export const GET = withRequestLogging("/api/admin/backups/[filename]", handleGet);
