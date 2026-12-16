// Unprefixed cookies on HTTPS previously accepted sibling-domain state.
// #1017: treating every signed-in browser as an enrollment blocked account
// switching, and handling errors before binding state lost the original flow.
import { NextRequest } from "next/server";
import { expect, it } from "vitest";
import { GET } from "@/app/auth/oidc/[provider]/callback/route";
import { cancelOidc, finishOidc } from "@/app/actions/oidc";
import { newSession } from "@/lib/login-methods";
import {
  continuationAction,
  exchangeAuthorization,
  finishCookie,
  pendingIdentity,
  type OidcStart,
} from "@/lib/oidc";
import { completeAuthorization, formReceipt } from "@/lib/oidc-account";
import { db } from "@/tests/integration/helpers/db";

type Browser = { session: { userId: string; sessionId: string } | null; jar: Map<string, string> };
type Begin = (
  claims?: Record<string, string | number | boolean>,
  input?: OidcStart
) => Promise<URLSearchParams>;
const invite = "/auth/accept-cohost?token=example";
const form = { name: "New account", inviteCode: "" };

async function callback(query: URLSearchParams) {
  const response = await GET(
    new NextRequest("http://localhost:3000/auth/oidc/google/callback?" + query),
    {
      params: Promise.resolve({ provider: "google" }),
    }
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const url = new URL(response.headers.get("Location")!);
  expect(url.origin).toBe("http://localhost:3000");
  return url.pathname + url.search;
}

async function account(email: string) {
  const user = await db.user.create({ data: { email, activatedAt: new Date() } });
  const method = await db.signInMethod.findFirstOrThrow({ where: { userId: user.id } });
  await db.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: new Date() } });
  return (await newSession(db, user.id, method.id)).session;
}

export function oidcRegressionCases(begin: Begin, browser: Browser) {
  it.each(["login", "register"] as const)(
    "allows signed-in %s to switch accounts without attaching to the initiating account",
    async (purpose) => {
      const first = await account("first@example.test");
      browser.session = first;
      const query = await begin(
        { email_verified: true, email: "invalid" },
        { provider: "google", purpose, redirect: invite }
      );
      expect(await callback(query)).toBe("/auth/oidc/finish");
      const { row, proof } = await pendingIdentity();
      expect(proof.email).toBeNull();
      expect(continuationAction(row, browser.session)).toBe("register");
      const receipt = formReceipt(row.id, first.sessionId);
      expect(await finishOidc(receipt)).toEqual({ error: true });
      expect(browser.session).toEqual(first);
      expect(await finishOidc(receipt, form)).toEqual({ url: invite });
      const owner = browser.session.userId;
      expect(owner).not.toBe(first.userId);
      browser.session = first;
      expect(
        await callback(await begin({}, { provider: "google", purpose, redirect: invite }))
      ).toBe(invite);
      expect(browser.session.userId).toBe(owner);
      expect(await db.federatedIdentity.count()).toBe(1);
      expect(await db.user.count()).toBe(2);
    }
  );

  it("requires the matching account and explicit consent when an email belongs to someone else", async () => {
    const email = "owner@example.test";
    const owner = await account(email);
    browser.session = await account("other@example.test");
    const query = await begin({ email, email_verified: true });
    await completeAuthorization(await exchangeAuthorization("google", query));
    const { row } = await pendingIdentity();
    expect(continuationAction(row, browser.session)).toBe("wrong");
    const receipt = formReceipt(row.id, browser.session.sessionId);
    expect(await finishOidc(receipt)).toEqual({ error: true });
    expect(await finishOidc(receipt, form)).toEqual({ error: true });
    browser.session = owner;
    expect(continuationAction(row, browser.session)).toBe("link");
    expect(await finishOidc(receipt)).toEqual({ error: true });
    expect(await db.federatedIdentity.count()).toBe(0);
    expect(await finishOidc(formReceipt(row.id, owner.sessionId))).toEqual({ url: "/dashboard" });
    expect(browser.session.userId).toBe(owner.userId);
  });

  it("cancels only the matching pending form and preserves unrelated attempts and the original session", async () => {
    const first = await account("first@example.test");
    browser.session = first;
    await callback(await begin());
    const old = await pendingIdentity();
    await callback(await begin({ sub: "another" }));
    const current = await pendingIdentity();
    expect(finishCookie()).toBe("rsvp-oidc-finish");
    const key = browser.jar.get(finishCookie());
    expect(await cancelOidc(formReceipt(old.row.id, first.sessionId))).toEqual({ error: true });
    expect(browser.jar.get(finishCookie())).toBe(key);
    const receipt = formReceipt(current.row.id, first.sessionId);
    expect(await cancelOidc(receipt)).toEqual({ url: "/profile" });
    expect(browser.jar.has(finishCookie())).toBe(false);
    expect(browser.session).toEqual(first);
    expect(await db.authTransaction.findMany({ select: { id: true } })).toEqual([
      { id: old.row.id },
    ]);
    browser.jar.set(finishCookie(), key!);
    expect(await finishOidc(receipt, form)).toEqual({ error: true });
  });

  it.each([
    ["enroll", invite, "/profile?error=oidc"],
    ["check", "//elsewhere.test", "/profile?error=oidc"],
    ["check", invite + "&extra=secret", invite + "&error=oidc"],
    ["login", invite, "/auth/sign-in?error=oidc&redirect=" + encodeURIComponent(invite)],
  ] as const)(
    "routes %s cancellation to its bound destination and consumes state once (%s)",
    async (purpose, redirect, expected) => {
      const original = await account("existing@example.test");
      browser.session = original;
      const query = await begin(
        {},
        {
          purpose,
          provider: "google",
          redirect,
          methodId: purpose === "check" ? "method" : undefined,
        }
      );
      const cancelled = new URLSearchParams({
        state: query.get("state")!,
        error: "access_denied",
        error_description: "provider detail",
      });
      browser.session = null;
      expect(await callback(cancelled)).toBe("/auth/sign-in?error=oidc");
      browser.session = original;
      expect(await callback(cancelled)).toBe(expected);
      expect(await callback(query)).toBe("/auth/sign-in?error=oidc");
      expect(await db.authTransaction.count()).toBe(0);
      expect(browser.session).toEqual(original);
      expect(await db.federatedIdentity.count()).toBe(0);
    }
  );

  it("returns a successful identity check to the co-host invitation in the same session", async () => {
    await callback(await begin());
    const { row } = await pendingIdentity();
    expect(await finishOidc(formReceipt(row.id), form)).toEqual({ url: "/dashboard" });
    const method = await db.federatedIdentity.findFirstOrThrow();
    const original = browser.session;
    const query = await begin(
      {},
      {
        purpose: "check",
        provider: "google",
        methodId: method.id,
        redirect: invite + "&extra=drop",
      }
    );
    expect(await callback(query)).toBe(invite);
    expect(browser.session).toEqual(original);
  });

  it("promotes an existing guest account when registration matches its verified email, after independent proof and invite check", async () => {
    await db.systemConfig.upsert({
      where: { key: "open_registration" },
      create: { key: "open_registration", value: "false" },
      update: { value: "false" },
    });
    await db.hostInviteCode.create({ data: { code: "HOST-PROMOTE", maxUses: 1 } });
    const email = "invited-guest@example.test";
    const guest = await account(email);
    const query = await begin(
      { email, email_verified: true },
      { provider: "google", purpose: "register", redirect: "/dashboard" }
    );
    expect(await callback(query)).toBe("/auth/oidc/finish");
    const { row, proof } = await pendingIdentity();
    expect(proof.register).toBe(true);
    browser.session = guest;
    const receipt = formReceipt(row.id, guest.sessionId);
    expect(await finishOidc(receipt)).toEqual({ error: true });
    expect(await finishOidc(receipt, { name: "Promoted Host", inviteCode: "WRONG" })).toEqual({
      error: true,
    });
    expect(await db.federatedIdentity.count()).toBe(0);
    expect(
      await finishOidc(receipt, { name: "Promoted Host", inviteCode: "HOST-PROMOTE" })
    ).toEqual({ url: "/dashboard" });
    expect(
      await db.user.findUniqueOrThrow({
        where: { id: guest.userId },
        select: { role: true, name: true },
      })
    ).toEqual({ role: "HOST", name: "Promoted Host" });
    expect(
      (await db.hostInviteCode.findUniqueOrThrow({ where: { code: "HOST-PROMOTE" } })).uses
    ).toBe(1);
    expect(await db.federatedIdentity.count()).toBe(1);
    expect(browser.session.sessionId).not.toBe(guest.sessionId);

    const secondQuery = await begin(
      { sub: "second-google-sub", email, email_verified: true },
      { provider: "google", purpose: "register" }
    );
    expect(await callback(secondQuery)).toBe("/auth/oidc/finish");
    const second = await pendingIdentity();
    expect(second.proof.register).toBe(true);
    expect(await finishOidc(formReceipt(second.row.id, browser.session.sessionId))).toEqual({
      error: true,
    });

    const loginGuest = await account("stay-guest@example.test");
    const loginQuery = await begin(
      { sub: "login-sub", email: "stay-guest@example.test", email_verified: true },
      { provider: "google", purpose: "login" }
    );
    expect(await callback(loginQuery)).toBe("/auth/oidc/finish");
    const loginPending = await pendingIdentity();
    expect(loginPending.proof.register).toBeUndefined();
    browser.session = loginGuest;
    expect(
      await finishOidc(formReceipt(loginPending.row.id, loginGuest.sessionId), {
        name: "Bypass",
        inviteCode: "HOST-PROMOTE",
      })
    ).toEqual({ error: true });
    expect(await finishOidc(formReceipt(loginPending.row.id, loginGuest.sessionId))).toEqual({
      url: "/dashboard",
    });
    expect(
      (
        await db.user.findUniqueOrThrow({
          where: { id: loginGuest.userId },
          select: { role: true },
        })
      ).role
    ).toBe("GUEST");
  });
}
