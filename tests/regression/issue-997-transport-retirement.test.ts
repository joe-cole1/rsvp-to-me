// Root cause (#997): Phase 6 permanently retires the standalone Cloudflare Email
// Worker package and direct Twilio integration so unsupported transports cannot be
// re-invoked at runtime or fall back to SMTP when a retired selector remains active.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { sendRenderedEmail } from "@/lib/email";
import { sendAccountSms } from "@/lib/sms";

function listFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") files.push(...listFiles(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

/**
 * Detects consecutive `api`, `twilio`, `com` hostname tokens without substring URL matching.
 */
function containsRetiredTwilioHost(source: string): boolean {
  const tokens = source.toLowerCase().split(/[^a-z0-9]+/);
  for (let i = 0; i <= tokens.length - 3; i += 1) {
    if (tokens[i] === "api" && tokens[i + 1] === "twilio" && tokens[i + 2] === "com") {
      return true;
    }
  }
  return false;
}

describe("#997 retired transports removal and fail-closed guards", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("removes the Cloudflare Worker package, worker helper, and Twilio webhook directory", () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, "worker"))).toBe(false);
    expect(fs.existsSync(path.join(root, "lib", "worker-email.ts"))).toBe(false);
    expect(fs.existsSync(path.join(root, "app", "api", "webhooks", "twilio"))).toBe(false);
  });

  it("contains zero references to api.twilio.com in app, lib, components, and messages", () => {
    expect(containsRetiredTwilioHost(`https://${["api", "twilio", "com"].join(".")}/v1`)).toBe(
      true
    );
    expect(containsRetiredTwilioHost("https://example.com/status")).toBe(false);

    const root = process.cwd();
    const matches: string[] = [];
    for (const dir of ["app", "lib", "components", "messages"]) {
      for (const file of listFiles(path.join(root, dir))) {
        const text = fs.readFileSync(file, "utf8");
        if (containsRetiredTwilioHost(text)) {
          matches.push(path.relative(root, file));
        }
      }
    }
    expect(matches).toEqual([]);
  });

  it("blocks retired email Worker and direct Twilio sends even if dormant SMTP env vars exist", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.com");
    vi.stubEnv("CLOUDFLARE_WORKER_EMAIL_URL", "https://worker.example.com");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "secret");
    vi.stubEnv("TWILIO_PHONE_NUMBER", "+15551234567");

    vi.spyOn(db.systemConfig, "findMany").mockResolvedValue([]);
    vi.spyOn(db.systemConfig, "findUnique").mockResolvedValue(null);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      sendRenderedEmail(
        { to: "admin@example.com", subject: "Test", html: "<p>Test</p>" },
        "account"
      )
    ).rejects.toThrow("Email could not be sent");
    await expect(sendAccountSms("+15551234567", "Code 123456")).rejects.toThrow(
      "SMS transport retired"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
