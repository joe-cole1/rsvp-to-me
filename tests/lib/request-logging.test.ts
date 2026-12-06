// #342: request IDs and request logging.

import { afterEach, describe, expect, it, vi } from "vitest";

// The logger reads LOG_LEVEL when it loads, before any test hook runs.
vi.hoisted(() => {
  process.env.LOG_LEVEL = "debug";
});
import { NextRequest } from "next/server";
import { isValidRequestId, resolveRequestId, REQUEST_ID_HEADER } from "@/lib/request-id";
import { logRequestError, withRequestLogging } from "@/lib/request-logging";
import { proxy } from "../../proxy";

type Line = Record<string, unknown>;

/** Structured log lines; other console output (a printed stack) goes to `raw`. */
function captureLogs() {
  const lines: Line[] = [];
  const raw: unknown[][] = [];
  const record = (...args: unknown[]) => {
    try {
      lines.push(JSON.parse(String(args[0])) as Line);
    } catch {
      raw.push(args);
    }
  };
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  // Non-enumerable so `expect(lines).toEqual([...])` compares only the lines.
  return Object.defineProperty(lines, "raw", { value: raw }) as Line[] & { raw: unknown[][] };
}

function request(path: string, headers?: Record<string, string>) {
  return new NextRequest(`http://localhost:3000${path}`, { headers });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("request IDs", () => {
  it("accepts plain tokens and rejects values that could break a log line or header", () => {
    expect(isValidRequestId("7f3a9c1e-2b4d-4e8f-9a1b-0c2d3e4f5a6b")).toBe(true);
    expect(isValidRequestId("req_abc.123:def")).toBe(true);
    expect(isValidRequestId("short")).toBe(false);
    expect(isValidRequestId("a".repeat(129))).toBe(false);
    expect(isValidRequestId("abc defgh")).toBe(false);
    expect(isValidRequestId("abcdefgh\nforged")).toBe(false);
    expect(isValidRequestId('abcdefgh"}')).toBe(false);
    expect(isValidRequestId(null)).toBe(false);
  });

  it("keeps a valid inbound ID and replaces anything else with a UUID", () => {
    const kept = resolveRequestId(new Headers({ [REQUEST_ID_HEADER]: "upstream-1234" }));
    expect(kept).toBe("upstream-1234");

    const replaced = resolveRequestId(new Headers({ [REQUEST_ID_HEADER]: "bad id" }));
    expect(replaced).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId(new Headers())).not.toBe(replaced);
  });

  it("Proxy forwards one ID to the app and returns it to the client", () => {
    const fresh = proxy(request("/dashboard"));
    const id = fresh.headers.get(REQUEST_ID_HEADER);
    expect(isValidRequestId(id)).toBe(true);
    expect(fresh.headers.get(`x-middleware-request-${REQUEST_ID_HEADER}`)).toBe(id);
    expect(fresh.headers.get("x-middleware-override-headers")).toContain(REQUEST_ID_HEADER);

    const upstream = proxy(request("/dashboard", { [REQUEST_ID_HEADER]: "upstream-1234" }));
    expect(upstream.headers.get(REQUEST_ID_HEADER)).toBe("upstream-1234");

    const hostile = proxy(request("/dashboard", { [REQUEST_ID_HEADER]: "x" }));
    expect(hostile.headers.get(REQUEST_ID_HEADER)).not.toBe("x");
    expect(hostile.headers.get(`x-middleware-request-${REQUEST_ID_HEADER}`)).toBe(
      hostile.headers.get(REQUEST_ID_HEADER)
    );
  });
});

describe("withRequestLogging", () => {
  it("logs one line with route pattern, status and duration, never the path or query", async () => {
    const lines = captureLogs();
    const GET = withRequestLogging(
      "/api/uploads/[filename]",
      async (_req: NextRequest, ctx: { params: Promise<{ filename: string }> }) => {
        await ctx.params;
        return Response.json({ ok: true }, { status: 201 });
      }
    );

    const res = await GET(
      request("/api/uploads/private-name.jpg?token=secret-value", {
        [REQUEST_ID_HEADER]: "upstream-1234",
      }),
      { params: Promise.resolve({ filename: "private-name.jpg" }) }
    );

    expect(res.status).toBe(201);
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("upstream-1234");
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatchObject({
      level: "info",
      message: "http.request",
      requestId: "upstream-1234",
      meta: { method: "GET", route: "/api/uploads/[filename]", status: 201 },
    });
    expect(typeof (line.meta as Line).durationMs).toBe("number");
    expect(JSON.stringify(line)).not.toContain("private-name");
    expect(JSON.stringify(line)).not.toContain("secret-value");
  });

  it("uses error level for 5xx and debug level for quiet successful routes", async () => {
    const lines = captureLogs();
    const failing = withRequestLogging("/api/x", () => new Response(null, { status: 503 }));
    const quiet = withRequestLogging("/api/health", () => new Response("ok"), { quiet: true });
    const quietDenied = withRequestLogging(
      "/api/health",
      () => new Response(null, { status: 403 }),
      {
        quiet: true,
      }
    );

    await failing(request("/api/x"));
    await quiet(request("/api/health"));
    await quietDenied(request("/api/health"));

    expect(lines.map((l) => l.level)).toEqual(["error", "debug", "info"]);
  });

  it("hides quiet successful routes at the default info level", async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.resetModules();
    const { withRequestLogging: fresh } = await import("@/lib/request-logging");
    const lines = captureLogs();

    await fresh("/api/health", () => new Response("ok"), { quiet: true })(request("/api/health"));
    expect(lines).toHaveLength(0);
  });

  // Review of #960: rethrowing left Next.js's 500 without the ID and let
  // onRequestError log the same failure under a different generated ID.
  it("answers a thrown handler error with a 500 that keeps the request ID", async () => {
    const lines = captureLogs();
    const error = new TypeError("guest@example.com is broken");
    const GET = withRequestLogging("/api/x", () => {
      throw error;
    });

    const res = await GET(request("/api/x"));
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const id = res.headers.get(REQUEST_ID_HEADER);
    expect(isValidRequestId(id)).toBe(true);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: "error",
      requestId: id,
      meta: { status: 500, error: "TypeError", route: "/api/x" },
    });
    expect(JSON.stringify(lines[0])).not.toContain("guest@example.com");
    // #981: the stack frames ride on the same line; the raw error is never printed.
    const frames = (lines[0].meta as Line).frames as string[];
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.length).toBeLessThanOrEqual(10);
    for (const frame of frames) expect(frame).toMatch(/^at /);
    expect(lines.raw).toEqual([]);
  });

  it("keeps an upstream ID on a thrown handler error", async () => {
    captureLogs();
    const GET = withRequestLogging("/api/x", async () => {
      throw new Error("boom");
    });
    const res = await GET(request("/api/x", { [REQUEST_ID_HEADER]: "upstream-1234" }));
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("upstream-1234");
  });

  it("adds the ID to responses whose headers are immutable", async () => {
    captureLogs();
    const GET = withRequestLogging("/api/x", () =>
      Response.redirect("http://localhost:3000/elsewhere", 307)
    );

    const res = await GET(request("/api/x"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/elsewhere");
    expect(isValidRequestId(res.headers.get(REQUEST_ID_HEADER))).toBe(true);
  });
});

describe("logRequestError", () => {
  it("records route, type, digest and request ID but not the message", () => {
    const lines = captureLogs();
    const error = Object.assign(new Error("secret address 1 Main St"), { digest: "12345" });

    logRequestError(
      error,
      {
        method: "POST",
        headers: { [REQUEST_ID_HEADER]: ["upstream-1234", "ignored-5678"] },
      },
      { routePath: "/e/[slug]", routeType: "action" }
    );

    expect(lines).toEqual([
      expect.objectContaining({
        level: "error",
        message: "http.request.error",
        requestId: "upstream-1234",
        meta: {
          method: "POST",
          route: "/e/[slug]",
          routeType: "action",
          error: "Error",
          digest: "12345",
          frames: expect.arrayContaining([expect.stringMatching(/^at /)]),
        },
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain("Main St");
  });

  it("makes up an ID when the request has none", () => {
    const lines = captureLogs();
    logRequestError(
      "boom",
      { method: "GET", headers: {} },
      { routePath: "/", routeType: "render" }
    );
    expect(isValidRequestId(lines[0].requestId as string)).toBe(true);
    expect((lines[0].meta as Line).error).toBe("string");
  });
});

describe("logger requestId", () => {
  it("lifts requestId to the top level and still masks personal fields", async () => {
    const lines = captureLogs();
    const { logger } = await import("@/lib/logger");

    logger.info("example", { requestId: "upstream-1234", email: "guest@example.com" });
    logger.info("only-id", { requestId: "upstream-1234" });

    expect(lines[0]).toMatchObject({ requestId: "upstream-1234", meta: { email: "••••••••" } });
    expect(lines[1]).toEqual(
      expect.objectContaining({ requestId: "upstream-1234", message: "only-id" })
    );
    expect(lines[1]).not.toHaveProperty("meta");
  });
});
