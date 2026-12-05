// #347–#349: email transports previously exposed no safe recent outcomes,
// and an SMTP connection test also sent a message. Custom domains need coverage
// on the real outbound send path as well as the URL validator.
import { createServer } from "node:net";
import { once } from "node:events";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendRenderedEmail, testEmailConfig, verifySavedSmtp } from "@/lib/email";
import { recentEmailDiagnostics, startEmailDiagnostic } from "@/lib/email-diagnostics";

// A Redis double for the diagnostics list: `ops` records each queued command.
const { config, redis, ops, getReadyRedisClient } = vi.hoisted(() => {
  const ops: unknown[][] = [];
  const redis = { exec: vi.fn(), lRange: vi.fn(), multi: () => chain };
  const chain = {
    lPush: (...args: unknown[]) => (ops.push(["lPush", ...args]), chain),
    lTrim: (...args: unknown[]) => (ops.push(["lTrim", ...args]), chain),
    pExpire: (...args: unknown[]) => (ops.push(["pExpire", ...args]), chain),
    exec: () => redis.exec(),
  };
  return { config: {} as Record<string, string>, redis, ops, getReadyRedisClient: vi.fn() };
});
const stored = () =>
  ops.flatMap(([command, , value]) => (command === "lPush" ? [JSON.parse(value as string)] : []));
vi.mock("@/lib/config", () => ({ getSystemConfigMap: async () => config }));
vi.mock("@/lib/redis", () => ({ getReadyRedisClient }));
vi.mock("@/lib/worker-email", async () =>
  (await import("@/tests/helpers/worker-email-fixture")).mockWorkerEmailTransport()
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const key of Object.keys(config)) delete config[key];
  ops.length = 0;
});

describe("email operations", () => {
  it("submits to a custom HTTPS domain and exports only safe diagnostic fields", async () => {
    Object.assign(config, {
      email_provider: "cloudflare",
      cloudflare_worker_email_url: "https://mailer.example.com",
    });
    vi.stubEnv("CLOUDFLARE_WORKER_API_SECRET", "worker-fixture-secret");
    getReadyRedisClient.mockReturnValue({ withCommandOptions: () => redis });
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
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
      "https://mailer.example.com/send",
      expect.objectContaining({ method: "POST" })
    );
    await vi.waitFor(() => expect(redis.exec).toHaveBeenCalledOnce());
    // One list entry per attempt, capped at 200 rows, kept for 24 hours.
    expect(ops.map(([command, , ...args]) => [command, ...args])).toEqual([
      ["lPush", expect.any(String)],
      ["lTrim", 0, 199],
      ["pExpire", 86_400_000],
    ]);
    const [entry] = stored();
    expect(entry).toEqual({
      id: expect.any(String),
      at: expect.any(Number),
      elapsedMs: expect.any(Number),
      category: "admin_test",
      provider: "cloudflare",
      outcome: "accepted",
    });
    redis.lRange.mockResolvedValue([
      JSON.stringify({ ...entry, raw: "private provider metadata" }),
      JSON.stringify({ ...entry, at: Date.now() - 86_400_001 }),
      "broken",
    ]);
    expect(await recentEmailDiagnostics()).toEqual({ available: true, entries: [entry] });
  });

  it("records a mixed provider submission as one row and reports an unavailable store", async () => {
    getReadyRedisClient.mockReturnValue({ withCommandOptions: () => redis });
    redis.exec.mockRejectedValue(new Error("private Redis error"));
    const finish = startEmailDiagnostic("event", "smtp");
    expect(() =>
      finish([{ status: "accepted" }, { status: "failed", reason: "rejected" }])
    ).not.toThrow();
    await vi.waitFor(() => expect(redis.exec).toHaveBeenCalledOnce());
    expect(stored()[0]).toMatchObject({
      outcome: "partial",
      reason: "rejected",
    });
    getReadyRedisClient.mockReturnValue(null);
    expect(await recentEmailDiagnostics()).toEqual({ available: false });
  });

  it("records fallback separately and distinguishes SMTP rejection from connection failure", async () => {
    Object.assign(config, {
      email_provider: "cloudflare",
      cloudflare_worker_email_url: "https://mailer.example.com",
      smtp_host: "smtp.example.com",
    });
    vi.stubEnv("CLOUDFLARE_WORKER_API_SECRET", "worker-fixture-secret");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 400 })));
    const transport = nodemailer.createTransport({ jsonTransport: true });
    vi.spyOn(transport, "sendMail").mockRejectedValue(
      Object.assign(new Error("private provider response"), {
        code: "EENVELOPE",
        responseCode: 550,
      })
    );
    vi.spyOn(nodemailer, "createTransport").mockReturnValueOnce(transport);
    getReadyRedisClient.mockReturnValue({ withCommandOptions: () => redis });
    await expect(
      sendRenderedEmail({ to: "guest@example.com", subject: "subject", html: "body" })
    ).rejects.toMatchObject({ outcome: { status: "failed", reason: "rejected" } });
    await vi.waitFor(() => expect(redis.exec).toHaveBeenCalledTimes(2));
    expect(stored()).toMatchObject([
      { category: "host_test", provider: "cloudflare", outcome: "failed", reason: "rejected" },
      { category: "host_test", provider: "smtp", outcome: "failed", reason: "rejected" },
    ]);
  });

  it("does not count an unacknowledged Cloudflare test send as accepted", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: false })));
    const result = await testEmailConfig("admin@example.com", {
      provider: "cloudflare",
      from: "notify@example.com",
      smtp: { port: 587, secure: false },
      cloudflare: { url: "https://mailer.example.com", secret: "fixture-secret" },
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
