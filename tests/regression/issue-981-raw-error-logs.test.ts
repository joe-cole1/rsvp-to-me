// Issue #981 — raw error details reached the application logs.
//
// Root cause: v2.2.0 promised that request logs leave error messages out, but
// `withRequestLogging` also printed the raw error with
// `console.error(`[${requestId}]`, error)` to keep the stack, and the language
// lookups in `i18n/event-locale.ts` and `i18n/installation.ts` printed theirs the
// same way. An error message (and the first stack line, which repeats it) can
// hold an email address, a phone number or a token taken from the request.
//
// #986/#999 extend this to all production app events. Names and digests can contain
// injected text, and so can stack lines. v3.0.0 audit F-10: leaving out every
// position made failures impossible to locate, so positions of real app files are
// back, without function names (tests/regression/v3-log-references.test.ts).
import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  configFind: vi.fn(),
  eventFind: vi.fn(),
  eventFindMany: vi.fn(),
  header: vi.fn<(name: string) => string | null>(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: { findUnique: m.configFind },
    event: { findUnique: m.eventFind, findMany: m.eventFindMany },
  },
}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: m.header }) }));

import { logSafe, safeErrorFields } from "@/lib/logger";
import { logRequestError, withRequestLogging } from "@/lib/request-logging";
import { REQUEST_ID_HEADER } from "@/lib/request-id";
import { getInstallationLocale } from "@/i18n/installation";
import { eventFallbackLocales, getRequestEventLocale } from "@/i18n/event-locale";

const EMAIL = "pat.guest@example.test";
const PHONE = "+15550100199";
const TOKEN = "rsvp_tok_9f8e7d6c5b4a";
const SECRETS = [EMAIL, PHONE, TOKEN];
const secretError = () => new TypeError(`RSVP failed for ${EMAIL} (${PHONE}) token=${TOKEN}`);

type Line = { level: string; message: string; requestId?: string; meta?: Record<string, unknown> };

let output: unknown[][];
/** What the console would have written, with errors printed as Node prints them. */
function everything() {
  return output.map((args) => format(...args)).join("\n");
}
function lines(): Line[] {
  return output.map((args) => JSON.parse(String(args[0])) as Line);
}
function expectNoSecrets() {
  for (const secret of SECRETS) expect(everything()).not.toContain(secret);
  expect(everything()).not.toContain("RSVP failed");
}
/** Only positions in app files: this test file is not one, and no text comes along. */
function expectOnlyPositions(meta: Record<string, unknown> | undefined) {
  expect(meta).not.toHaveProperty("stack");
  for (const frame of (meta?.frames as string[] | undefined) ?? [])
    expect(frame).toMatch(/^(?:app|i18n|lib)\/[\w./-]+\.ts:\d+:\d+$/);
}
beforeEach(() => {
  output = [];
  // Every console channel is captured, so a raw print anywhere would show up.
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(args);
    });
  }
});
afterEach(() => vi.restoreAllMocks());

describe("#981 safeErrorFields", () => {
  it("keeps the name, never the message or the first stack line", () => {
    const error = secretError();
    const fields = safeErrorFields(error);
    expect(fields.error).toBe("TypeError");
    expectOnlyPositions(fields as unknown as Record<string, unknown>);
    const json = JSON.stringify(fields);
    for (const secret of SECRETS) expect(json).not.toContain(secret);
    expect(json).not.toContain(error.stack!.split("\n")[0]);
  });

  it("drops message lines shaped like stack frames", () => {
    const fields = safeErrorFields(new Error(`first line\n    at ${EMAIL} (${TOKEN}:1:1)`));
    expect(fields).not.toHaveProperty("frames");
    expect(JSON.stringify(fields)).not.toMatch(new RegExp(`${EMAIL}|${TOKEN}`));
  });

  it("drops forged frames and reserves digests for the Next.js hook", () => {
    const error = Object.assign(new Error(EMAIL), { digest: "4242", stack: "    at " + TOKEN });
    expect(safeErrorFields(error)).toEqual({ error: "Error" });
  });

  it("records only the type of a non-Error value", () => {
    expect(safeErrorFields(`${EMAIL} ${TOKEN}`)).toEqual({ error: "string" });
    expect(safeErrorFields({ message: EMAIL, phone: PHONE })).toEqual({ error: "object" });
  });
});

describe("#981 request logs", () => {
  it("a thrown route handler logs one line with ID, route, status, position and safe error type", async () => {
    const GET = withRequestLogging("/api/uploads/[filename]", () => {
      throw secretError();
    });
    const response = await GET(
      new Request("http://localhost:3000/api/uploads/x", {
        headers: { [REQUEST_ID_HEADER]: "upstream-9810" },
      })
    );
    expect(response.status).toBe(500);
    expect(lines()).toEqual([
      expect.objectContaining({
        level: "error",
        message: "http.request",
        requestId: "upstream-9810",
        meta: expect.objectContaining({
          method: "GET",
          route: "/api/uploads/[filename]",
          status: 500,
          error: "TypeError",
          durationMs: expect.any(Number),
        }),
      }),
    ]);
    expectOnlyPositions(lines()[0].meta);
    expectNoSecrets();
  });

  it("onRequestError logs ID, route and digest without stack text", () => {
    logRequestError(
      Object.assign(secretError(), { digest: "981" }),
      { method: "POST", headers: { [REQUEST_ID_HEADER]: "upstream-9811" } },
      { routePath: "/e/[slug]", routeType: "action" }
    );
    expect(lines()).toEqual([
      expect.objectContaining({
        message: "http.request.error",
        requestId: "upstream-9811",
        meta: expect.objectContaining({ route: "/e/[slug]", digest: "981", error: "TypeError" }),
      }),
    ]);
    expectOnlyPositions(lines()[0].meta);
    expectNoSecrets();
  });

  it("logSafe records a swallowed error without stack text", async () => {
    expect(await Promise.reject(secretError()).catch(logSafe("guestRSVP"))).toBeNull();
    expect(lines()).toEqual([
      expect.objectContaining({
        level: "warn",
        meta: expect.objectContaining({ error: "TypeError" }),
      }),
    ]);
    expectOnlyPositions(lines()[0].meta);
    expectNoSecrets();
  });
});

describe("#981 language fallbacks", () => {
  it.each([
    [
      "installation",
      async () => {
        m.configFind.mockRejectedValueOnce(secretError());
        expect(await getInstallationLocale()).toBe("en-US");
      },
    ],
    [
      "event",
      async () => {
        m.header.mockImplementation((name) => (name === "x-event-slug" ? "party" : null));
        m.eventFind.mockRejectedValueOnce(secretError());
        expect(await getRequestEventLocale()).toBeNull();
      },
    ],
    [
      "events",
      async () => {
        m.configFind.mockResolvedValue(null);
        m.eventFindMany.mockRejectedValueOnce(secretError());
        expect((await eventFallbackLocales(["event-1"]))("event-1")).toBe("en-US");
      },
    ],
  ] as const)("the %s lookup falls back with one safe warning", async (source, run) => {
    await run();
    expect(lines()).toEqual([
      expect.objectContaining({
        level: "warn",
        message: "i18n.locale_fallback",
        meta: expect.objectContaining({ source, error: "TypeError" }),
      }),
    ]);
    expectOnlyPositions(lines()[0].meta);
    expectNoSecrets();
  });
});
