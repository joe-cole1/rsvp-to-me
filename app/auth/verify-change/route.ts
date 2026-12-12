import { NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/event-social";
export function GET() {
  return NextResponse.redirect(getAppOrigin() + "/profile", {
    headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" },
  });
}
