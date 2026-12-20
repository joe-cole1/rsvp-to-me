import { type NextRequest } from "next/server";
import {
  advance,
  isFormContentType,
  origin,
  readForm,
  recoveryRedirectLocation,
  sessionCookie,
} from "@/lib/recovery/flow";
import { cookieName } from "@/lib/recovery/grant";
import { savedCodes } from "@/lib/recovery/saved-codes";

export async function POST(request: NextRequest) {
  if (
    request.headers.get("origin") !== origin() ||
    !isFormContentType(request.headers.get("content-type")) ||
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
        Location: recoveryRedirectLocation(status, form),
      },
    });
  } catch {
    return new Response(null, { status: 400 });
  }
}
