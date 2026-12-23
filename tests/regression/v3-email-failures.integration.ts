// Root cause (v3.0.0 audit F-04): /setup always answered "check your email", even
// when no email service was configured or it could not be reached, and the log
// named no reason. Without a provider nothing was queued, so nothing was logged.
// Ordinary sign-in must keep one answer for every address in the same situations.
import "@/tests/helpers/english-request-locale";
import { once } from "node:events";
import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const m = vi.hoisted(() => ({
  tasks: [] as Promise<unknown>[],
  limit: vi.fn(),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<unknown>) => void m.tasks.push(task()),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => ({ get: vi.fn() }),
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));

import { sendMagicLinkAction, startAdminSetupAction } from "@/app/actions/auth";

const owner = "owner@example.test";
const stranger = "stranger@example.test";
const problem =
  "We could not send the setup email. Check the server email configuration and try again.";
const logged: string[] = [];
let relay: Server | undefined;
let mail: string[] = [];

/** A mail server that accepts everything, without TLS or sign-in. */
async function startRelay() {
  relay = createServer((socket) => {
    let data = false;
    socket.on("error", () => {});
    socket.write("220 fixture\r\n");
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\r\n")) {
        if (data) {
          if (line === ".") {
            data = false;
            socket.write("250 queued\r\n");
          }
          continue;
        }
        const command = line.split(" ")[0].toUpperCase();
        if (command === "RCPT") mail.push(line);
        if (command === "DATA") {
          data = true;
          socket.write("354 go ahead\r\n");
        } else if (command === "QUIT") socket.end("221 bye\r\n");
        else if (command) socket.write("250 ok\r\n");
      }
    });
  }).listen(0, "127.0.0.1");
  await once(relay, "listening");
  return (relay.address() as AddressInfo).port;
}
async function closedPort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
const configureSmtp = (port: number) => {
  vi.stubEnv("EMAIL_PROVIDER", "smtp");
  vi.stubEnv("SMTP_HOST", "127.0.0.1");
  vi.stubEnv("SMTP_PORT", String(port));
};
const services = {
  // Without a provider, development prints messages to the console instead.
  "no provider": async () => vi.stubEnv("NODE_ENV", "production"),
  "an unreachable server": async () => configureSmtp(await closedPort()),
  "a working server": async () => configureSmtp(await startRelay()),
};
const events = () => logged.map((line) => JSON.parse(line) as { message: string; meta?: object });

beforeEach(async () => {
  await truncateAll();
  m.tasks.length = 0;
  logged.length = 0;
  mail = [];
  m.limit.mockReset().mockResolvedValue({ success: true });
  for (const key of ["EMAIL_PROVIDER", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"])
    vi.stubEnv(key, "");
  for (const key of ["SMTP_SECURE", "CLOUDFLARE_API_TOKEN", "APPRISE_EMAIL_URL"])
    vi.stubEnv(key, "");
  vi.stubEnv("INITIAL_ADMIN_EMAIL", owner);
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((line) => void logged.push(String(line)));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  relay?.close();
  relay = undefined;
});

describe("first administrator setup", () => {
  it.each([
    ["no provider", "configuration"],
    ["an unreachable server", "connection"],
  ] as const)("reports %s, whatever address was entered", async (service, reason) => {
    await services[service]();
    const answers = [];
    for (const address of [owner, stranger])
      answers.push(await startAdminSetupAction(address, "Owner"));
    expect(answers).toEqual([
      { success: false, error: problem },
      { success: false, error: problem },
    ]);
    expect(events()).toEqual([
      expect.objectContaining({ message: "auth.setup_email_unavailable", meta: { reason } }),
      expect.objectContaining({ message: "auth.setup_email_unavailable", meta: { reason } }),
    ]);
    expect(logged.join()).not.toMatch(/example\.test|127\.0\.0\.1/);
    expect(await db.user.count({ where: { email: { not: null } } })).toBe(0);
    // A failed check never uses up the setup attempts.
    expect(m.limit.mock.calls.every(([, limit]) => limit === 10)).toBe(true);
  });
  it("sends the message once the service works", async () => {
    await services["a working server"]();
    const answers = [];
    for (const address of [owner, stranger])
      answers.push(await startAdminSetupAction(address, "Owner"));
    const same = { success: true, flowId: expect.stringMatching(/^[a-f0-9]{48}$/) };
    expect(answers).toEqual([same, same]);
    await Promise.all(m.tasks);
    expect(mail).toEqual([`RCPT TO:<${owner}>`]);
    expect(events()).toEqual([]);
  });
  it("limits checks and stays silent about email once an administrator exists", async () => {
    m.limit.mockResolvedValueOnce({ success: false, reset: new Date(Date.now() + 90_000) });
    expect(await startAdminSetupAction(owner, "Owner")).toEqual({
      success: false,
      error: "Too many attempts. Try again in 2 min.",
    });
    expect(events()).toEqual([]);
    await db.user.create({ data: { email: "admin@example.test", role: "ADMIN" } });
    expect(await startAdminSetupAction(owner, "Owner")).toMatchObject({ success: true });
    expect(events()).toEqual([]);
  });
});

describe("ordinary sign-in", () => {
  it.each(Object.keys(services) as (keyof typeof services)[])(
    "gives known and unknown addresses the same answer with %s",
    async (service) => {
      await services[service]();
      await db.user.create({ data: { email: owner, role: "GUEST" } });
      const answers = [];
      for (const address of [owner, stranger]) answers.push(await sendMagicLinkAction(address));
      const same = { success: true, flowId: expect.stringMatching(/^[a-f0-9]{48}$/) };
      expect(answers).toEqual([same, same]);
      await Promise.all(m.tasks);
      expect(mail).toEqual(service === "a working server" ? [`RCPT TO:<${owner}>`] : []);
      expect(events()).toEqual(
        service === "an unreachable server"
          ? [
              expect.objectContaining({
                message: "auth.delivery_failed",
                meta: expect.objectContaining({ channel: "email", reason: "connection" }),
              }),
            ]
          : []
      );
    }
  );
});
