// Regression test (#973): the admin **Send test email** could hang on an SMTP server
// that stopped answering.
//
// Root cause: the SMTP branch of testEmailConfig built its own Nodemailer transport
// and awaited verify() and sendMail() outside the shared transport context, so it
// had no time limit. A server that sent its greeting and then went quiet held the
// request for Nodemailer's socket timeout (10 minutes). It now runs through
// getSmtpTransport inside createTransportContext, like every other send and
// **Verify handshake**: it stops at TRANSPORT_TIMEOUT_MS, closes the connection
// and records a `timeout` diagnostic.
import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testEmailConfig } from "@/lib/email";
import { TRANSPORT_TIMEOUT_MS } from "@/lib/notifications/transport";

const { recorded } = vi.hoisted(() => ({ recorded: vi.fn() }));
vi.mock("@/lib/config", () => ({ getSystemConfigMap: async () => ({}) }));
vi.mock("@/lib/delivery-diagnostics", () => ({
  startEmailDiagnostic:
    (category: string, provider: string) => (results: { status: string }[], reason?: string) =>
      recorded({ category, provider, statuses: results.map(({ status }) => status), reason }),
}));

// The deadline is 30 seconds; run it at a test-friendly length instead.
const SHORT_DEADLINE_MS = 300;
const realSetTimeout = globalThis.setTimeout;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#973 SMTP Send test email time limit", () => {
  it("stops and closes the connection when the server goes quiet after its greeting", async () => {
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: () => void,
      delay?: number,
      ...args: unknown[]
    ) =>
      realSetTimeout(
        handler,
        delay === TRANSPORT_TIMEOUT_MS ? SHORT_DEADLINE_MS : delay,
        ...args
      )) as typeof setTimeout);

    const sockets: Socket[] = [];
    const commands: string[] = [];
    let closed = false;
    // Greets, then never answers a command: only a time limit can end the test.
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("close", () => (closed = true));
      socket.write("220 quiet.example ESMTP\r\n");
      socket.setEncoding("utf8").on("data", (chunk: string) => {
        commands.push(
          ...chunk
            .trim()
            .split("\r\n")
            .map((line) => line.split(" ")[0])
        );
      });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");

    try {
      const started = Date.now();
      const result = await testEmailConfig("admin@example.com", {
        provider: "smtp",
        from: "notify@example.com",
        smtp: { host: address.address, port: address.port, secure: false },
        cloudflare: {},
      });
      expect(result).toEqual({
        success: false,
        error: "SMTP connection failed. Check your host, port, credentials, and network settings.",
      });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(commands).toEqual(["EHLO"]);
      // The quiet connection is closed rather than left open.
      await vi.waitFor(() => expect(closed).toBe(true));
      expect(recorded).toHaveBeenCalledExactlyOnceWith({
        category: "admin_test",
        provider: "smtp",
        statuses: ["uncertain"],
        reason: "timeout",
      });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 10_000);
});
