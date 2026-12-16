// Root cause (#998 / QC-LOW-03): GET /auth/verify returned a raw HTML confirmation
// document without an explicit <html lang="..."> declaration, preventing assistive
// technology from inferring German, Spanish, or Dutch document language.

import { fixture, resetProof, token } from "@/tests/helpers/login-fixture";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session-user", () => ({
  getSessionUser: vi.fn().mockResolvedValue(null),
}));

import { GET } from "@/app/auth/verify/route";

const origin = "http://localhost:3000";

describe("GET /auth/verify document language declaration (#998)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    resetProof();
  });

  it.each(["en-US", "de-DE", "es-ES", "nl-NL"] as const)(
    "renders <html lang=%s> without consuming the login token",
    async (locale) => {
      fixture.browser = locale;
      const response = await GET(new NextRequest(`${origin}/auth/verify?token=${token}`));
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(`<!doctype html><html lang="${locale}">`);
      expect(html).toContain("</html>");
      expect(fixture.store.magicToken.updateMany).not.toHaveBeenCalled();
    }
  );
});
