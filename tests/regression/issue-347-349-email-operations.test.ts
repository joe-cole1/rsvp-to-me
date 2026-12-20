// #347–#349: email transports previously exposed no safe recent outcomes,
// and an SMTP connection test also sent a message. Custom domains need coverage
// on the real outbound send path as well as the URL validator.
import { createServer } from "node:net";
import { once } from "node:events";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendRenderedEmail, testEmailConfig, verifySavedSmtp } from "@/lib/email";
import { recentEmailDiagnostics, startEmailDiagnostic } from "@/lib/delivery-diagnostics";

// A PostgreSQL double for the diagnostics table: `rows` stores persisted entries.
const { config, mockTransaction, mockExecuteRaw, mockQueryRaw, mockCreate, rows } = vi.hoisted(
  () => {
    const rows: Record<string, unknown>[] = [];
    const mockExecuteRaw = vi.fn().mockResolvedValue(1);
    const mockCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      rows.push(data);
      return data;
    });
    const mockQueryRaw = vi.fn();
    const mockTransaction = vi.fn(
      async (
        fn: (tx: {
          $executeRaw: typeof mockExecuteRaw;
          deliveryDiagnostic: { create: typeof mockCreate };
        }) => Promise<unknown>
      ) => fn({ $executeRaw: mockExecuteRaw, deliveryDiagnostic: { create: mockCreate } })
    );
    return {
      config: {} as Record<string, string>,
      mockTransaction,
      mockExecuteRaw,
      mockQueryRaw,
      mockCreate,
      rows,
    };
  }
);
const stored = () => rows;
vi.mock("@/lib/config", () => ({ getSystemConfigMap: async () => config }));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: { findUnique: async () => null },
    $transaction: mockTransaction,
    $queryRaw: mockQueryRaw,
    deliveryDiagnostic: { create: mockCreate },
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const key of Object.keys(config)) delete config[key];
  rows.length = 0;
});

describe("email operations", () => {
  it("submits to Cloudflare Email REST API and exports only safe diagnostic fields", async () => {
    Object.assign(config, {
      email_provider: "cloudflare_api",
      cloudflare_account_id: "0123456789abcdef0123456789abcdef",
    });
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-api-fixture-secret");
    mockTransaction.mockImplementation(
      async (
        fn: (tx: {
          $executeRaw: typeof mockExecuteRaw;
          deliveryDiagnostic: { create: typeof mockCreate };
        }) => Promise<unknown>
      ) => fn({ $executeRaw: mockExecuteRaw, deliveryDiagnostic: { create: mockCreate } })
    );
    mockExecuteRaw.mockResolvedValue(1);
    mockCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      rows.push(data);
      return data;
    });
    const fetch = vi.fn().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal("fetch", fetch);
    await expect(
      sendRenderedEmail(
        {
          to: "guest@example.com",
          subject: "private subject",
          html: "private body",
        },
        "admin_test"
      )
    ).resolves.toEqual({ status: "accepted" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/email/sending/send",
      expect.objectContaining({ method: "POST" })
    );
    await vi.waitFor(() => expect(mockCreate).toHaveBeenCalledOnce());
    // Bounded timeout transaction statements + safe diagnostic fields persisted.
    expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
    const [raw] = stored();
    expect(raw).toEqual({
      id: expect.any(String),
      at: expect.any(Date),
      elapsedMs: expect.any(Number),
      channel: "email",
      category: "admin_test",
      provider: "cloudflare_api",
      outcome: "accepted",
      reason: null,
    });
    const expectedEntry = {
      id: raw.id,
      at: (raw.at as Date).getTime(),
      elapsedMs: raw.elapsedMs,
      category: "admin_test",
      provider: "cloudflare_api",
      outcome: "accepted",
    };
    mockQueryRaw.mockResolvedValue([
      { ...raw, extraField: "private provider metadata" },
      { ...raw, outcome: "invalid_outcome" },
    ]);
    expect(await recentEmailDiagnostics()).toEqual({ available: true, entries: [expectedEntry] });
  });

  it("records a mixed provider submission as one row and reports an unavailable store", async () => {
    mockTransaction.mockRejectedValue(new Error("private PostgreSQL error"));
    const finish = startEmailDiagnostic("event", "smtp");
    expect(() =>
      finish([{ status: "accepted" }, { status: "failed", reason: "rejected" }])
    ).not.toThrow();
    await vi.waitFor(() => expect(mockTransaction).toHaveBeenCalledOnce());
    mockQueryRaw.mockRejectedValue(new Error("db offline"));
    expect(await recentEmailDiagnostics()).toEqual({ available: false });
  });

  it("records fallback separately and distinguishes SMTP rejection from connection failure", async () => {
    Object.assign(config, {
      email_provider: "cloudflare_api",
      cloudflare_account_id: "0123456789abcdef0123456789abcdef",
      smtp_host: "smtp.example.com",
    });
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-api-fixture-secret");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 400 })));
    const transport = nodemailer.createTransport({ jsonTransport: true });
    vi.spyOn(transport, "sendMail").mockRejectedValue(
      Object.assign(new Error("private provider response"), {
        code: "EENVELOPE",
        responseCode: 550,
      })
    );
    vi.spyOn(nodemailer, "createTransport").mockReturnValueOnce(transport);
    mockTransaction.mockImplementation(
      async (
        fn: (tx: {
          $executeRaw: typeof mockExecuteRaw;
          deliveryDiagnostic: { create: typeof mockCreate };
        }) => Promise<unknown>
      ) => fn({ $executeRaw: mockExecuteRaw, deliveryDiagnostic: { create: mockCreate } })
    );
    mockExecuteRaw.mockResolvedValue(1);
    mockCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      rows.push(data);
      return data;
    });
    await expect(
      sendRenderedEmail({ to: "guest@example.com", subject: "subject", html: "body" })
    ).rejects.toMatchObject({ outcome: { status: "failed", reason: "rejected" } });
    await vi.waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    expect(stored()).toMatchObject([
      { category: "host_test", provider: "cloudflare_api", outcome: "failed", reason: "rejected" },
      { category: "host_test", provider: "smtp", outcome: "failed", reason: "rejected" },
    ]);
  });

  it("does not count an unacknowledged Cloudflare test send as accepted", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ success: false })));
    const result = await testEmailConfig("admin@example.com", {
      provider: "cloudflare_api",
      from: "notify@example.com",
      smtp: { port: 587, secure: false },
      cloudflare: {
        accountId: "0123456789abcdef0123456789abcdef",
        apiToken: "cf-api-fixture-secret",
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects a plaintext-only SMTP relay without sending auth or mail commands", async () => {
    const commands: string[] = [];
    const relay = createServer((socket) => {
      socket.write("220 fixture SMTP\r\n");
      socket.setEncoding("utf8").on("data", (chunk: string) => {
        for (const command of chunk.trim().split("\r\n")) {
          commands.push(command.split(" ")[0]);
          socket.write(command.startsWith("EHLO") ? "250 fixture\r\n" : "502 Not supported\r\n");
        }
      });
    }).listen(0, "127.0.0.1");
    await once(relay, "listening");
    const address = relay.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");
    Object.assign(config, {
      smtp_host: address.address,
      smtp_port: String(address.port),
      smtp_secure: "false",
      smtp_user: "fixture-user",
    });
    vi.stubEnv("SMTP_HOST", address.address);
    vi.stubEnv("SMTP_PASS", "fixture-password");
    try {
      expect(await verifySavedSmtp()).toBe("tls");
      expect(commands).toEqual(["EHLO", "STARTTLS"]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        relay.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });
});
