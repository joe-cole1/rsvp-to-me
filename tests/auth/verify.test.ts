import "@/tests/helpers/english-request-locale";
import { beforeEach, expect, it, vi } from "vitest";
import { fixture, resetProof, token } from "@/tests/helpers/login-fixture";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/auth/verify/route";
const origin = "http://localhost:3000";
function request(redirect = "", other = origin) {
  return new NextRequest(
    origin + "/auth/verify?token=" + token + "&redirect=" + encodeURIComponent(redirect),
    { method: "POST", headers: { origin: other, host: "external.test" } }
  );
}
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  resetProof();
});
it.each(["", "invalid", "a".repeat(129)])(
  "rejects malformed tokens without a session",
  async (value) => {
    const result = await GET(new NextRequest(origin + "/auth/verify?token=" + value));
    expect(result.headers.get("location")).toBe(origin + "/auth/sign-in?error=invalid-token");
    expect(fixture.store.magicToken.findFirst).not.toHaveBeenCalled();
  }
);
it("rejects cross-site confirmation before consuming", async () => {
  expect((await POST(request("", "https://another.test"))).status).toBe(403);
  expect(fixture.store.magicToken.updateMany).not.toHaveBeenCalled();
});
it.each([
  "/e/party",
  "//other.test",
  "https://other.test",
  "javascript:alert(1)",
  "/\\evil.example",
  "",
])("issues an HttpOnly cookie and enforces a local redirect for %s", async (redirect) => {
  const response = await POST(request(redirect));
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    origin + (redirect === "/e/party" ? redirect : "/dashboard")
  );
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.cookies.get("rsvp-session")).toMatchObject({
    value: "sealed",
    httpOnly: true,
    sameSite: "lax",
  });
  expect(fixture.store.magicToken.updateMany).toHaveBeenCalledWith({
    where: { id: "challenge", used: false, expiresAt: { gt: expect.any(Date) } },
    data: { used: true, usedAt: expect.any(Date) },
  });
});
it.each(["expired", "consumed", "race"])("refuses a %s proof", async (state) => {
  if (state === "expired") fixture.stored.expiresAt = new Date(0);
  if (state === "consumed") fixture.stored.used = true;
  if (state === "race") fixture.store.magicToken.updateMany.mockResolvedValueOnce({ count: 0 });
  const res = await POST(request());
  expect(res.headers.get("location")).toContain("error=invalid-token");
  expect(fixture.store.session.create).not.toHaveBeenCalled();
  expect(fixture.seal).not.toHaveBeenCalled();
});
