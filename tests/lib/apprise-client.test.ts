import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPRISE_MAX_NOTIFY_RESPONSE_BYTES,
  checkAppriseDetails,
  checkAppriseStatus,
  sendAppriseNotificationWithSignal,
  sendAppriseNotification,
} from "@/lib/apprise/client";
import type { ResolvedAppriseConfig } from "@/lib/apprise/config";
import { createTransportContext, TRANSPORT_TIMEOUT_MS } from "@/lib/notifications/transport";

const CONFIG: ResolvedAppriseConfig = {
  status: "configured",
  url: "http://apprise:8000",
  authHeader: `Basic ${Buffer.from("user:pass").toString("base64")}`,
};

const NOTIFY_REQ = {
  urls: "tgram://123456:token/987654",
  body: "Hello from RSVP to Me",
  title: "Event update",
};

describe("lib/apprise/client.ts", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("probes GET /status and GET /details with Accept: application/json and Basic Auth", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            degraded: false,
            stateless_enabled: true,
            status: { details: ["OK"] },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: "2.3.0", schemas: [{ service_name: "tgram" }] }), {
          status: 200,
        })
      );

    await expect(checkAppriseStatus(CONFIG)).resolves.toEqual({ ok: true, status: 200 });
    await expect(checkAppriseDetails(CONFIG)).resolves.toEqual({
      ok: true,
      status: 200,
      version: "2.3.0",
      schemaCount: 1,
    });

    expect(fetchMock.mock.calls[0][0]).toBe("http://apprise:8000/status");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        Accept: "application/json",
        Authorization: CONFIG.authHeader,
      },
    });
    expect(fetchMock.mock.calls[1][0]).toBe("http://apprise:8000/details");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        Accept: "application/json",
        Authorization: CONFIG.authHeader,
      },
    });
  });

  it("rejects empty, plain-text, incomplete, or degraded /status and incomplete /details responses", async () => {
    for (const badStatus of [
      "OK",
      JSON.stringify("OK"),
      "[]",
      "{}",
      JSON.stringify({ unrelated: true }),
      JSON.stringify({ degraded: false }),
      JSON.stringify({ degraded: false, stateless_enabled: true }),
      JSON.stringify({ degraded: true, stateless_enabled: true, status: { details: ["OK"] } }),
      JSON.stringify({ degraded: false, stateless_enabled: false, status: { details: ["OK"] } }),
      JSON.stringify({ degraded: false, stateless_enabled: true, status: { details: [] } }),
      JSON.stringify({
        degraded: false,
        stateless_enabled: true,
        status: { details: ["OK", "ERROR"] },
      }),
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(badStatus, { status: 200 }));
      await expect(checkAppriseStatus(CONFIG)).resolves.toEqual({
        ok: false,
        status: 200,
        error: "invalid_response",
      });
    }

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          degraded: false,
          stateless_enabled: true,
          status: { details: ["OK"] },
        }),
        { status: 200 }
      )
    );
    await expect(checkAppriseStatus(CONFIG)).resolves.toEqual({ ok: true, status: 200 });

    for (const badDetails of [
      "{}",
      "[]",
      JSON.stringify({ version: "2.2.0" }),
      JSON.stringify({ schemas: [] }),
      JSON.stringify({ version: "", schemas: [] }),
      JSON.stringify({ version: "   ", schemas: [] }),
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(badDetails, { status: 200 }));
      await expect(checkAppriseDetails(CONFIG)).resolves.toEqual({
        ok: false,
        status: 200,
        error: "invalid_response",
      });
    }
  });

  it("reports auth rejection and HTTP 421 on /details", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Access Denied" }), { status: 401 })
      )
      .mockResolvedValueOnce(new Response("", { status: 421 }));

    await expect(checkAppriseStatus(CONFIG)).resolves.toEqual({
      ok: false,
      status: 401,
      error: "auth_rejected",
    });
    await expect(checkAppriseDetails(CONFIG)).resolves.toEqual({
      ok: false,
      status: 421,
      error: "http_error",
    });
  });

  it("maps unconfigured and invalid config/request states before calling fetch", async () => {
    await expect(sendAppriseNotification({ status: "unconfigured" }, NOTIFY_REQ)).resolves.toEqual({
      status: "skipped",
      reason: "unavailable",
    });
    await expect(
      sendAppriseNotification({ status: "invalid", reason: "insecure_url" }, NOTIFY_REQ)
    ).resolves.toEqual({
      status: "failed",
      reason: "rejected",
    });
    await expect(
      sendAppriseNotification(CONFIG, { ...NOTIFY_REQ, urls: "tgram://1/2,tgram://1/3" })
    ).resolves.toEqual({
      status: "failed",
      reason: "rejected",
    });
    await expect(sendAppriseNotification(CONFIG, { ...NOTIFY_REQ, body: "" })).resolves.toEqual({
      status: "failed",
      reason: "rejected",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends single-URL POST /notify with required headers and accepts valid JSON ack", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: null, details: [] }), { status: 200 })
    );

    await expect(sendAppriseNotification(CONFIG, NOTIFY_REQ)).resolves.toEqual({
      status: "accepted",
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://apprise:8000/notify");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Apprise-Log-Level": "error",
        Authorization: CONFIG.authHeader,
      },
    });
    expect(JSON.parse(init.body)).toEqual(NOTIFY_REQ);
  });

  it.each([401, 403])("maps HTTP %s auth rejection to failed/rejected", async (status) => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Access Denied" }), { status })
    );
    await expect(sendAppriseNotification(CONFIG, NOTIFY_REQ)).resolves.toEqual({
      status: "failed",
      reason: "rejected",
    });
  });

  it.each([400, 406, 408, 413, 414, 421, 424, 429, 431, 500, 502, 503])(
    "maps HTTP %s conservatively to uncertain/unconfirmed",
    async (status) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "fail" }), { status }));
      await expect(sendAppriseNotification(CONFIG, NOTIFY_REQ)).resolves.toEqual({
        status: "uncertain",
        reason: "unconfirmed",
      });
    }
  );

  it("maps malformed ack, non-Apprise 200 JSON, error-bearing 200 ack, oversized ack, and network/redirect errors to uncertain", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("not-json", { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: null }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "partial", details: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response("x".repeat(APPRISE_MAX_NOTIFY_RESPONSE_BYTES + 1), { status: 200 })
      )
      .mockRejectedValueOnce(new TypeError("redirect error"));

    for (let i = 0; i < 7; i++) {
      await expect(sendAppriseNotification(CONFIG, NOTIFY_REQ)).resolves.toEqual({
        status: "uncertain",
        reason: "unconfirmed",
      });
    }
  });

  it("aborts and reports uncertain at the shared TransportContext deadline", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url, init) => {
      capturedSignal = init.signal;
      return new Promise(() => {});
    });

    const pending = sendAppriseNotification(CONFIG, NOTIFY_REQ, createTransportContext());
    await vi.advanceTimersByTimeAsync(TRANSPORT_TIMEOUT_MS);

    await expect(pending).resolves.toEqual({ status: "uncertain", reason: "unconfirmed" });
    expect(capturedSignal?.aborted).toBe(true);
  });
  it.each([
    [424, "provider_failed"],
    [429, "throttled"],
    [503, "throttled"],
    [200, "malformed_ack"],
  ] as const)("records safe detail for %i without enabling fallback", async (status, reason) => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
    const detail = vi.fn();
    expect(
      await sendAppriseNotificationWithSignal(
        CONFIG,
        NOTIFY_REQ,
        new AbortController().signal,
        detail
      )
    ).toEqual({ status: "uncertain", reason: "unconfirmed" });
    expect(detail).toHaveBeenCalledWith(reason);
  });
});
