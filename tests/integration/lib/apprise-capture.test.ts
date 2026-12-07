import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APPRISE_MAX_NOTIFY_RESPONSE_BYTES, sendAppriseNotification } from "@/lib/apprise/client";
import type { ResolvedAppriseConfig } from "@/lib/apprise/config";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import type {
  EventUpdateMessage,
  NotificationAdapter,
  NotificationRecipient,
} from "@/lib/notifications/types";

const servers: ReturnType<typeof createServer>[] = [];
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  );
});

async function startCaptureServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Capture server did not bind TCP");
  return `http://127.0.0.1:${addr.port}`;
}

const MESSAGE: EventUpdateMessage = {
  kind: "event_update",
  id: "capture-update-1",
  eventSlug: "capture-party",
  eventTitle: "Capture Party",
  body: "Update body",
  hostName: "Host",
};

const RECIPIENT: NotificationRecipient = {
  id: "guest-1",
  locale: "en-US",
  destinations: {
    email: "tgram://123456:token/987654",
    sms: "+15550001111",
  },
  policy: { channels: ["email", "sms"] },
};

function makeAdapters(
  config: ResolvedAppriseConfig,
  fallbackDeliver: NotificationAdapter["deliver"]
) {
  const primary: NotificationAdapter = {
    channel: "email",
    available: true,
    kinds: ["event_update"],
    deliver: (_message, targets, context) =>
      Promise.all(
        targets.map((target) =>
          sendAppriseNotification(
            config,
            { urls: target.destination, body: MESSAGE.body, title: MESSAGE.eventTitle },
            context
          )
        )
      ),
  };
  const fallback: NotificationAdapter = {
    channel: "sms",
    available: true,
    kinds: ["event_update"],
    deliver: fallbackDeliver,
  };
  return [primary, fallback] as const;
}

describe("Apprise capture-transport integration", () => {
  it("observes one downstream submission and zero fallback when the ack is dropped", async () => {
    const submissions: string[] = [];
    const baseUrl = await startCaptureServer((req, _res, body) => {
      submissions.push(`${req.method} ${req.url} ${body}`);
      // Simulate downstream accepting the request and dropping the socket before sending an ack.
      req.socket.destroy();
    });

    const fallbackDeliver = vi.fn(async () => [{ status: "accepted" as const }]);
    const report = await dispatchNotification(
      MESSAGE,
      [RECIPIENT],
      makeAdapters({ status: "configured", url: baseUrl }, fallbackDeliver)
    );

    expect(submissions).toHaveLength(1);
    expect(fallbackDeliver).not.toHaveBeenCalled();
    expect(report.summary).toEqual({ accepted: 0, skipped: 0, failed: 0, uncertain: 1 });
    expect(report.deliveries[0].attempts).toEqual([
      { channel: "email", outcome: { status: "uncertain", reason: "unconfirmed" } },
    ]);
  });

  it.each([400, 424])(
    "observes one submission and zero fallback on HTTP %s from Apprise",
    async (status) => {
      let count = 0;
      const baseUrl = await startCaptureServer((_req, res) => {
        count++;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "downstream error" }));
      });

      const fallbackDeliver = vi.fn(async () => [{ status: "accepted" as const }]);
      const report = await dispatchNotification(
        MESSAGE,
        [RECIPIENT],
        makeAdapters({ status: "configured", url: baseUrl }, fallbackDeliver)
      );

      expect(count).toBe(1);
      expect(fallbackDeliver).not.toHaveBeenCalled();
      expect(report.summary.uncertain).toBe(1);
    }
  );

  it("stops fallback when a 200 acknowledgement exceeds the 64 KiB cap", async () => {
    let count = 0;
    const baseUrl = await startCaptureServer((_req, res) => {
      count++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: null,
          details: ["x".repeat(APPRISE_MAX_NOTIFY_RESPONSE_BYTES + 256)],
        })
      );
    });

    const fallbackDeliver = vi.fn(async () => [{ status: "accepted" as const }]);
    const report = await dispatchNotification(
      MESSAGE,
      [RECIPIENT],
      makeAdapters({ status: "configured", url: baseUrl }, fallbackDeliver)
    );

    expect(count).toBe(1);
    expect(fallbackDeliver).not.toHaveBeenCalled();
    expect(report.summary.uncertain).toBe(1);
  });

  it("allows fallback only on explicit 401/403 Apprise auth rejection", async () => {
    let count = 0;
    const baseUrl = await startCaptureServer((_req, res) => {
      count++;
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Access Denied" }));
    });

    const fallbackDeliver = vi.fn(async () => [{ status: "accepted" as const }]);
    const report = await dispatchNotification(
      MESSAGE,
      [RECIPIENT],
      makeAdapters({ status: "configured", url: baseUrl }, fallbackDeliver)
    );

    expect(count).toBe(1);
    expect(fallbackDeliver).toHaveBeenCalledOnce();
    expect(report.summary).toEqual({ accepted: 1, skipped: 0, failed: 0, uncertain: 0 });
    expect(report.deliveries[0].attempts).toEqual([
      { channel: "email", outcome: { status: "failed", reason: "rejected" } },
      { channel: "sms", outcome: { status: "accepted" } },
    ]);
  });
});
