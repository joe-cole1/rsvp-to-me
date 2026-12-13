import { NextResponse, type NextRequest } from "next/server";
import { exchangeAuthorization, oidcProvider } from "@/lib/oidc";
import { completeAuthorization } from "@/lib/oidc-account";
import { providerCallbackUrl } from "@/lib/oidc-config";
import { safeRedirectPath } from "@/lib/safe-redirect";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const id = oidcProvider.safeParse((await params).provider);
  if (!id.success) return new NextResponse(null, { status: 404, headers });
  let callback: string;
  try {
    callback = providerCallbackUrl(id.data);
  } catch {
    return new NextResponse(null, { status: 503, headers });
  }
  let destination = "/auth/sign-in?error=oidc";
  try {
    const exchange = await exchangeAuthorization(
      id.data,
      request.nextUrl.searchParams,
      (purpose, redirect) => {
        // Choose the retry surface only from claimed, browser-bound server state.
        if (purpose === "enroll" || purpose === "check") {
          const retry = new URL(safeRedirectPath(redirect), callback);
          retry.searchParams.set("error", "oidc");
          destination = retry.pathname + retry.search;
        } else if (redirect !== "/dashboard") {
          destination += "&redirect=" + encodeURIComponent(safeRedirectPath(redirect));
        }
      }
    );
    destination = safeRedirectPath(await completeAuthorization(exchange));
  } catch {
    // Never reflect a provider response or its parameters in the redirect.
  }
  return NextResponse.redirect(new URL(destination, callback), { status: 303, headers });
}
