// A stopped startup could never reach the normal notification settings.
// Check the independent credential and the exact proposed transport.
// Also covers F-07 / V3-QC-05: dark AppShell recovery page, InlineAlert
// status banners, application/x-www-form-urlencoded; charset=UTF-8 acceptance,
// allowlisted ?provider= preservation on POST failure, anonymous SMTP relays
// (both user and pass empty), half-populated auth-pair rejection, and explicit
// empty DB smtp_user/smtp_pass overriding .env fallback credentials.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, afterEach } from "vitest";
import { issueOperatorCode, readGrant, rotate, lifetime, cookieName } from "@/lib/recovery/grant";
import { isFormContentType, recoveryRedirectLocation, sessionCookie } from "@/lib/recovery/flow";
import { replacement } from "@/lib/recovery/repair";
import { deliver } from "@/lib/recovery/delivery";
import { Wizard } from "@/lib/recovery/Wizard";
import { decryptConfigStrict } from "@/lib/crypto";
import { emailConfig } from "@/lib/delivery-config";
import { deliveryRoutes } from "@/lib/delivery-routes";
import { resolveEffectiveDeliveryDetails } from "@/lib/delivery-policy.cjs";
import { APP_SHELL } from "@/lib/theme";
import { POST } from "@/app/auth/recover/submit/route";
import { NextRequest } from "next/server";
import english from "@/messages/en-US.json";
import { createRecoveryRequestHandler } from "@/scripts/recovery-server";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en-US",
}));
vi.mock("@/i18n/server", () => ({
  getRequestTranslator: async () => (key: string) =>
    key === "Ui.Recovery.title" ? english.Ui.Recovery.title : key,
}));

async function callRecoveryHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  opts: { method: string; url: string; headers?: Record<string, string>; body?: string }
) {
  const req = Readable.from(opts.body ? [Buffer.from(opts.body, "utf8")] : []) as IncomingMessage;
  req.method = opts.method;
  req.url = opts.url;
  req.headers = Object.fromEntries(
    Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );

  let statusCode = 200;
  const headers: Record<string, string | string[]> = {};
  let body = "";
  const res = {
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    writeHead(code: number, extraHeaders?: Record<string, string | string[]>) {
      statusCode = code;
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) headers[k.toLowerCase()] = v;
      }
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += chunk.toString();
      return this;
    },
  } as unknown as ServerResponse;

  await handler(req, res);
  return { statusCode, headers, body };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("expires and supersedes one-use grants without granting normal sign-in", () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.useFakeTimers();
  const first = issueOperatorCode();
  const current = issueOperatorCode();
  expect(readGrant(first)).toBeNull();
  const grant = readGrant(current, true)!;
  expect(grant.stage).toBe("operator");
  expect(readGrant(current)).toBeNull();
  const token = rotate({ ...grant, stage: "choose" });
  expect(readGrant(token)?.stage).toBe("choose");
  vi.advanceTimersByTime(lifetime * 1000);
  expect(readGrant(token)).toBeNull();
});
it("rejects cross-origin forms before reading the operator code", async () => {
  const request = new NextRequest("https://example.test/auth/recover/submit", {
    method: "POST",
    headers: {
      origin: "https://elsewhere.invalid",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "operator=ignored",
  });
  expect((await POST(request)).status).toBe(403);
});
it("accepts form content-type with charset parameters and rejects non-form types", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  expect(isFormContentType("application/x-www-form-urlencoded")).toBe(true);
  expect(isFormContentType("application/x-www-form-urlencoded; charset=UTF-8")).toBe(true);
  expect(isFormContentType("APPLICATION/X-WWW-FORM-URLENCODED;charset=utf-8")).toBe(true);
  expect(isFormContentType("application/json")).toBe(false);
  expect(isFormContentType("text/plain; charset=UTF-8")).toBe(false);
  expect(isFormContentType("multipart/form-data; boundary=abc")).toBe(false);
  expect(isFormContentType(undefined)).toBe(false);

  const charsetReq = new NextRequest("https://example.test/auth/recover/submit", {
    method: "POST",
    headers: {
      origin: "https://example.test",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: "operator=invalid-code",
  });
  const charsetRes = await POST(charsetReq);
  expect(charsetRes.status).toBe(303);
  expect(charsetRes.headers.get("location")).toBe("/auth/recover?status=expired");

  const jsonReq = new NextRequest("https://example.test/auth/recover/submit", {
    method: "POST",
    headers: {
      origin: "https://example.test",
      "content-type": "application/json",
    },
    body: JSON.stringify({ operator: "invalid-code" }),
  });
  expect((await POST(jsonReq)).status).toBe(403);
});
it("preserves only allowlisted provider values on failed POST redirects", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  expect(
    recoveryRedirectLocation("failed", new URLSearchParams({ provider: "smtp", pass: "secret" }))
  ).toBe("/auth/recover?status=failed&provider=smtp");
  expect(
    recoveryRedirectLocation("failed", new URLSearchParams({ provider: "cloudflare_api" }))
  ).toBe("/auth/recover?status=failed&provider=cloudflare_api");
  expect(recoveryRedirectLocation("failed", new URLSearchParams({ provider: "apprise" }))).toBe(
    "/auth/recover?status=failed&provider=apprise"
  );
  expect(recoveryRedirectLocation("failed", new URLSearchParams({ provider: "keep" }))).toBe(
    "/auth/recover?status=failed&provider=keep"
  );
  expect(recoveryRedirectLocation("failed", new URLSearchParams({ provider: "evil" }))).toBe(
    "/auth/recover?status=failed"
  );
  expect(recoveryRedirectLocation("expired", new URLSearchParams({ provider: "smtp" }))).toBe(
    "/auth/recover?status=expired"
  );

  // Real POST with a valid choose-stage session and half-populated SMTP fails closed and keeps ?provider=smtp.
  const operator = issueOperatorCode();
  const grant = readGrant(operator, true)!;
  const token = rotate({ ...grant, stage: "choose", upgrade: false });
  const req = new NextRequest("https://example.test/auth/recover/submit", {
    method: "POST",
    headers: {
      origin: "https://example.test",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      cookie: `${cookieName}=${token}`,
    },
    body: new URLSearchParams({
      provider: "smtp",
      id: "missing-admin",
      from: "sender@example.test",
      host: "smtp.example.test",
      port: "587",
      user: "only-user",
      pass: "",
    }).toString(),
  });
  const res = await POST(req);
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/auth/recover?status=failed&provider=smtp");
  expect(res.headers.get("set-cookie")).toContain(cookieName + "=");
  expect(sessionCookie("tok")).toContain("SameSite=Strict");
});
it("never falls back to stored SMTP for a rejected Cloudflare code", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  const account = "a".repeat(32);
  const changes = replacement(
    new URLSearchParams({
      provider: "cloudflare_api",
      account,
      token: randomUUID(),
      from: "sender@example.test",
    }),
    {}
  );
  const details = resolveEffectiveDeliveryDetails({ ...changes, smtp_host: "unused.invalid" });
  const fetch = vi.fn().mockResolvedValue(Response.json({ success: false }));
  vi.stubGlobal("fetch", fetch);
  await expect(deliver(details, "admin@example.test", "12345678")).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toContain(account);
});
describe("anonymous and authenticated SMTP relays", () => {
  it("allows anonymous SMTP relays when both user and pass are empty", () => {
    const changes = replacement(
      new URLSearchParams({
        provider: "smtp",
        host: "relay.example.test",
        from: "admin@example.test",
        port: "25",
        secure: "false",
      }),
      {}
    );
    expect(changes).toEqual({
      email_provider: "smtp",
      email_from: "admin@example.test",
      smtp_host: "relay.example.test",
      smtp_port: "25",
      smtp_secure: "false",
      smtp_auth_mode: "none",
      smtp_user: "",
      smtp_pass: "",
    });
    expect(
      replacement(
        new URLSearchParams({
          provider: "smtp",
          host: "relay.example.test",
          from: "admin@example.test",
          port: "587",
          user: "   ",
          pass: "",
        }),
        {}
      )
    ).toMatchObject({ smtp_auth_mode: "none", smtp_user: "", smtp_pass: "" });
  });

  it("encrypts authenticated SMTP credentials and preserves password whitespace", () => {
    vi.stubEnv("ENCRYPTION_KEY", randomUUID());
    const rawPass = "  secret with spaces  ";
    const changes = replacement(
      new URLSearchParams({
        provider: "smtp",
        host: "smtp.example.test",
        from: "admin@example.test",
        port: "465",
        secure: "true",
        user: " mailer ",
        pass: rawPass,
      }),
      {}
    );
    expect(changes.smtp_auth_mode).toBe("credentials");
    expect(changes.smtp_user).toBe("mailer");
    expect(changes.smtp_secure).toBe("true");
    expect(changes.smtp_pass).not.toBe(rawPass);
    expect(decryptConfigStrict(changes.smtp_pass)).toBe(rawPass);
  });

  it("rejects half-populated SMTP auth pairs and unsupported providers", () => {
    expect(replacement(new URLSearchParams({ provider: "keep" }), {})).toEqual({});
    expect(() =>
      replacement(
        new URLSearchParams({
          provider: "smtp",
          host: "smtp.example.test",
          from: "admin@example.test",
          port: "587",
          user: "mailer",
          pass: "",
        }),
        {}
      )
    ).toThrow("smtp");
    expect(() =>
      replacement(
        new URLSearchParams({
          provider: "smtp",
          host: "smtp.example.test",
          from: "admin@example.test",
          port: "587",
          user: "   ",
          pass: "secret",
        }),
        {}
      )
    ).toThrow("smtp");
    expect(() =>
      replacement(new URLSearchParams({ provider: "cloudflare", from: "admin@example.test" }), {})
    ).toThrow();
  });

  it("preserves legacy empty DB .env SMTP fallback while honoring explicit smtp_auth_mode=none", () => {
    vi.stubEnv("ENCRYPTION_KEY", randomUUID());
    vi.stubEnv("SMTP_HOST", "env-smtp.example.test");
    vi.stubEnv("SMTP_PORT", "587");
    vi.stubEnv("SMTP_USER", "env-user");
    vi.stubEnv("SMTP_PASS", "env-pass");

    // Absent DB keys still fall back to .env in both readiness and runtime.
    for (const mode of ["readiness", "runtime"] as const) {
      const fromEnv = resolveEffectiveDeliveryDetails({ email_provider: "smtp" }, process.env, {
        mode,
      });
      expect(fromEnv.smtpValid).toBe(true);
      expect(fromEnv.smtpConfig).toMatchObject({ user: "env-user", pass: "env-pass" });
    }
    expect(emailConfig({ email_provider: "smtp" }).smtp).toMatchObject({
      user: "env-user",
      pass: "env-pass",
    });

    // Legacy v2.2.1 DB rows with empty smtp_user/smtp_pass (no smtp_auth_mode) keep inheriting .env.
    for (const legacyMap of [
      { email_provider: "smtp", smtp_host: "env-smtp.example.test", smtp_user: "", smtp_pass: "" },
      {
        email_provider: "smtp",
        smtp_host: "ENV-SMTP.example.test",
        smtp_user: "mailer",
        smtp_pass: "",
      },
    ]) {
      const expectedUser = legacyMap.smtp_user || "env-user";
      for (const mode of ["readiness", "runtime"] as const) {
        const legacyDetails = resolveEffectiveDeliveryDetails(legacyMap, process.env, { mode });
        expect(legacyDetails.smtpValid).toBe(true);
        expect(legacyDetails.smtpConfig).toMatchObject({ user: expectedUser, pass: "env-pass" });
      }
      expect(emailConfig(legacyMap).smtp).toMatchObject({ user: expectedUser, pass: "env-pass" });
    }

    // Explicit smtp_auth_mode="none" overrides .env identically in readiness, runtime, and emailConfig.
    const anonMap = {
      email_provider: "smtp",
      smtp_host: "relay.example.test",
      smtp_port: "25",
      smtp_secure: "false",
      smtp_auth_mode: "none",
      smtp_user: "",
      smtp_pass: "",
    };
    for (const mode of ["readiness", "runtime"] as const) {
      const anonDetails = resolveEffectiveDeliveryDetails(anonMap, process.env, { mode });
      expect(anonDetails.smtpValid).toBe(true);
      expect(anonDetails.smtpConfig).toEqual({
        host: "relay.example.test",
        port: 25,
        secure: false,
        user: "",
        pass: undefined,
      });
    }
    expect(emailConfig(anonMap).smtp).toEqual({
      host: "relay.example.test",
      port: 25,
      secure: false,
      user: "",
      pass: undefined,
    });
  });

  it("skips dormant unreadable smtp_pass in anonymous mode and blocks .env fallback in credentials mode", () => {
    vi.stubEnv("ENCRYPTION_KEY", randomUUID());
    vi.stubEnv("SMTP_USER", "env-user");
    vi.stubEnv("SMTP_PASS", "env-pass");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const dormantAnon = {
      email_provider: "smtp",
      smtp_host: "relay.example.test",
      smtp_port: "25",
      smtp_secure: "false",
      smtp_auth_mode: "none",
      smtp_user: "",
      smtp_pass: "not-valid-v2",
    };
    for (const mode of ["readiness", "runtime"] as const) {
      const resolved = resolveEffectiveDeliveryDetails(dormantAnon, process.env, { mode });
      expect(resolved.smtpValid).toBe(true);
      expect(resolved.smtpConfig).toEqual({
        host: "relay.example.test",
        port: 25,
        secure: false,
        user: "",
        pass: undefined,
      });
    }
    expect(emailConfig(dormantAnon).smtp).toEqual({
      host: "relay.example.test",
      port: 25,
      secure: false,
      user: "",
      pass: undefined,
    });
    expect(errSpy).not.toHaveBeenCalled();

    for (const incompleteExplicit of [
      {
        email_provider: "smtp",
        smtp_host: "smtp.example.test",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_auth_mode: "credentials",
        smtp_user: "db-user",
        smtp_pass: "",
      },
      {
        email_provider: "smtp",
        smtp_host: "smtp.example.test",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_auth_mode: "credentials",
        smtp_user: "",
        smtp_pass: "",
      },
    ]) {
      for (const mode of ["readiness", "runtime"] as const) {
        expect(
          resolveEffectiveDeliveryDetails(incompleteExplicit, process.env, { mode }).smtpValid
        ).toBe(false);
      }
      expect(emailConfig(incompleteExplicit).smtp).toBeNull();
    }
    errSpy.mockRestore();
  });

  it("omits email from deliveryRoutes when smtp_auth_mode is credentials with empty fields", async () => {
    vi.stubEnv("SMTP_HOST", "env.example.test");
    vi.stubEnv("SMTP_USER", "env-user");
    vi.stubEnv("SMTP_PASS", "env-pass");
    const routes = await deliveryRoutes({
      email_provider: "smtp",
      email_from: "noreply@example.test",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "",
      smtp_pass: "",
    });
    expect(routes.email).toBeUndefined();
  });
});
it("renders dark-shell InlineAlerts and optional SMTP fields in the standalone wizard", async () => {
  const m = english.Ui.Recovery;
  const failedHtml = renderToStaticMarkup(
    await Wizard({
      state: {
        stage: "choose",
        admins: [{ id: "adm-1", name: "Admin", email: "admin@example.test" }],
        provider: "smtp",
        available: false,
        apprise: false,
      },
      status: "failed",
      provider: "smtp",
      locale: "en-US",
      upgrade: false,
    })
  );
  expect(failedHtml).toContain('role="alert"');
  expect(failedHtml).toContain(m.failed);
  expect(failedHtml).toContain(m.userOptional);
  expect(failedHtml).toContain(m.passwordOptional);
  expect(failedHtml).toContain(m.smtpAuthHint);
  expect(failedHtml).toContain(m.sidecar);
  expect(failedHtml).not.toContain("<small>");
  expect(failedHtml).toContain("font-size:13px");
  expect(failedHtml).not.toMatch(/name="user"[^>]*required/);
  expect(failedHtml).not.toMatch(/name="pass"[^>]*required/);

  const cancelledHtml = renderToStaticMarkup(
    await Wizard({ state: null, status: "cancelled", locale: "en-US", upgrade: false })
  );
  expect(cancelledHtml).toContain('role="status"');
  expect(cancelledHtml).toContain(m.cancelled);

  const { default: RecoveryPage, generateMetadata } = await import("@/app/auth/recover/page");
  expect(await generateMetadata()).toEqual({ title: m.title });
  const pageElement = await RecoveryPage({
    searchParams: Promise.resolve({ status: "failed", provider: "smtp" }),
  });
  const wizardElement = pageElement.props.children;
  const resolvedWizard = await wizardElement.type(wizardElement.props);
  const pageHtml = renderToStaticMarkup(
    pageElement.type({ ...pageElement.props, children: resolvedWizard })
  );
  expect(pageHtml).toContain(APP_SHELL.pageBg);
  expect(pageHtml).toContain('role="alert"');
  expect(pageHtml).toContain(m.title);
});

it("handles standalone recovery-server GET and POST with dark shell, charset=UTF-8, and provider preservation", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  const handler = createRecoveryRequestHandler();

  const getRes = await callRecoveryHandler(handler, {
    method: "GET",
    url: "/auth/recover",
  });
  expect(getRes.statusCode).toBe(200);
  expect(getRes.headers["content-type"]).toBe("text/html; charset=utf-8");
  expect(getRes.body).toContain(APP_SHELL.pageBg);

  const operator = issueOperatorCode();
  const grant = readGrant(operator, true)!;
  const token = rotate({ ...grant, stage: "choose", upgrade: true });
  const postFailedRes = await callRecoveryHandler(handler, {
    method: "POST",
    url: "/auth/recover/submit",
    headers: {
      origin: "https://example.test",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      cookie: `${cookieName}=${token}`,
    },
    body: new URLSearchParams({
      provider: "smtp",
      host: "smtp.example.test",
      port: "587",
      from: "sender@example.test",
      user: "only-user",
      pass: "",
    }).toString(),
  });
  expect(postFailedRes.statusCode).toBe(303);
  expect(postFailedRes.headers.location).toBe("/auth/recover?status=failed&provider=smtp");

  const jsonRes = await callRecoveryHandler(handler, {
    method: "POST",
    url: "/auth/recover/submit",
    headers: {
      origin: "https://example.test",
      "content-type": "application/json",
    },
    body: JSON.stringify({ operator: "ignored" }),
  });
  expect(jsonRes.statusCode).toBe(403);
});
