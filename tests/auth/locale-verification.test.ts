import { fixture as state, resetProof, token } from "@/tests/helpers/login-fixture";
import { NextRequest } from "next/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { verifySignInCode } from "@/lib/auth";
import { verifyMagicToken } from "@/tests/helpers/auth";
import { POST } from "@/app/auth/verify/route";
describe.each(["action", "route", "code"] as const)("verified LOGIN language via %s", (entry) => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.user.preferredLocale = null;
    state.browser = undefined;
    resetProof();
    state.store.user.updateMany.mockImplementation(async () => {
      state.user.preferredLocale = state.browser ?? null;
      return { count: 1 };
    });
  });
  async function verify() {
    if (entry !== "route") {
      expect(
        await (entry === "code"
          ? verifySignInCode(state.user.email, "012345", state.stored.flowId)
          : verifyMagicToken(token))
      ).toBe(true);
      return null;
    }
    const request = new NextRequest("http://localhost:3000/auth/verify?token=" + token, {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: "rsvp-locale=" + (state.browser ?? "") },
    });
    return POST(request);
  }
  function cookie(response: Awaited<ReturnType<typeof verify>>) {
    return (
      response?.cookies.get("rsvp-locale")?.value ??
      state.set.mock.calls.find((c) => c[0] === "rsvp-locale")?.[1]
    );
  }
  it("saved account wins and syncs conflicting browser cookie", async () => {
    state.user.preferredLocale = "nl-NL";
    state.browser = "en-US";
    expect(cookie(await verify())).toBe("nl-NL");
    expect(state.store.user.updateMany).not.toHaveBeenCalled();
  });
  it("adopts valid cookie only with a conditional null update", async () => {
    state.browser = "nl-NL";
    expect(cookie(await verify())).toBe("nl-NL");
    expect(state.store.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u", preferredLocale: null },
      data: { preferredLocale: "nl-NL" },
    });
  });
  it("leaves null account untouched without browser preference", async () => {
    expect(cookie(await verify())).toBeUndefined();
    expect(state.user.preferredLocale).toBeNull();
    expect(state.store.user.updateMany).not.toHaveBeenCalled();
  });
  it("never adopts for a non-LOGIN token", async () => {
    state.stored.type = "EMAIL_CHANGE";
    state.browser = "nl-NL";
    if (entry !== "route")
      expect(
        await (entry === "code"
          ? verifySignInCode(state.user.email, "012345", state.stored.flowId)
          : verifyMagicToken(token))
      ).toBe(false);
    else
      await POST(
        new NextRequest("http://localhost:3000/auth/verify?token=" + token, {
          method: "POST",
          headers: { origin: "http://localhost:3000", cookie: "rsvp-locale=nl-NL" },
        })
      );
    expect(state.store.user.updateMany).not.toHaveBeenCalled();
    expect(state.set).not.toHaveBeenCalled();
  });
});
