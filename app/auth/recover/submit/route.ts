import { type NextRequest } from "next/server";
import { advance, origin, sessionCookie, readForm } from "@/lib/recovery/flow";
import { cookieName, recoveryPath } from "@/lib/recovery/grant";
import { savedCodes } from "@/lib/recovery/saved-codes";

export async function POST(request: NextRequest) {
  if (
    request.headers.get("origin") !== origin() ||
    request.headers.get("content-type") !== "application/x-www-form-urlencoded" ||
    !request.body
  )
    return new Response(null, { status: 403 });
  try {
    const form = await readForm(request.body);
    const { status, token } = await advance(
      form,
      request.cookies.get(cookieName)?.value || "",
      false,
      savedCodes
    );
    return new Response(null, {
      status: 303,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": sessionCookie(token),
        Location: recoveryPath + (status ? "?status=" + status : ""),
      },
    });
  } catch {
    return new Response(null, { status: 400 });
  }
}
