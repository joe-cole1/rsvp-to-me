// Root cause (F-07 / V3-QC-05): recovery previously rejected anonymous SMTP
// relays, and overriding .env fallback via empty DB smtp_user/smtp_pass broke
// legacy v2.2.1 configurations that stored empty strings expecting .env fallback.
// Additionally, gateway saves could silently restore .env credentials when
// clearing or partially editing SMTP auth, and anonymous mode previously tried
// to decrypt dormant smtp_pass values. Saved sends also accepted incomplete or
// unbound credentials that the Test Email action rejected. This suite drives recovery and
// gateway save flows through PostgreSQL and an EHLO AUTH-advertising TCP SMTP
// capture server that rejects any AUTH command.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { getSystemConfig } from "@/app/actions/admin/config";
import { testEmailConfigAction } from "@/app/actions/admin/delivery";
import { createAdminUser } from "@/app/actions/admin/users";
import { configureGateway, previewDelivery } from "@/app/actions/gateways";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";
import { db } from "@/lib/db";
import { emailConfig } from "@/lib/delivery-config";
import { resolveEffectiveDeliveryDetails } from "@/lib/delivery-policy.cjs";
import {
  sendMagicLinkEmail,
  sendSavedEffectiveEmailTestNoFallback,
  verifySavedSmtp,
} from "@/lib/email";
import { deliver } from "@/lib/recovery/delivery";
import { advance } from "@/lib/recovery/flow";
import { issueOperatorCode } from "@/lib/recovery/grant";

const adminAuth = vi.hoisted(() => ({ value: { userId: "", sessionId: "" } }));
vi.mock("@/lib/auth-guards", () => ({
  assertAdmin: async () => adminAuth.value,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => "en-US" as const,
    getRequestTranslator: async () => (key: string) => key,
  };
});

const SMTP_KEYS = [
  "email_provider",
  "email_from",
  "smtp_host",
  "smtp_port",
  "smtp_secure",
  "smtp_auth_mode",
  "smtp_user",
  "smtp_pass",
  "cloudflare_account_id",
  "cloudflare_api_token",
];

const userIds: string[] = [];
const sockets = new Set<Socket>();
const servers: ReturnType<typeof createServer>[] = [];
let originalConfig: { key: string; value: string }[] = [];

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  );
  if (userIds.length) {
    await db.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  }
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  if (originalConfig.length) {
    await db.systemConfig.createMany({ data: originalConfig });
    originalConfig = [];
  }
  vi.unstubAllEnvs();
});

let tlsDir: string | null = null;
let tlsCreds: { key: string; cert: string } | null = null;

function getTestTlsCert() {
  if (tlsCreds) return tlsCreds;
  tlsDir = mkdtempSync(join(tmpdir(), "rsvp-smtp-tls-"));
  const keyPath = join(tlsDir, "key.pem");
  const certPath = join(tlsDir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" }
  );
  tlsCreds = {
    key: readFileSync(keyPath, "utf8"),
    cert: readFileSync(certPath, "utf8"),
  };
  return tlsCreds;
}

afterAll(() => {
  if (tlsDir) {
    rmSync(tlsDir, { recursive: true, force: true });
    tlsDir = null;
    tlsCreds = null;
  }
});

async function startSmtpCaptureServer(
  options: {
    advertiseAuth?: boolean;
    authMechanisms?: string[];
    startTls?: { key: string; cert: string };
    acceptAuthPlain?: string;
  } = {}
) {
  const advertiseAuth = options.advertiseAuth ?? true;
  const authMechanisms = options.authMechanisms ?? ["PLAIN", "LOGIN"];
  const startTls = options.startTls;
  const acceptAuthPlain = options.acceptAuthPlain;
  const commands: string[] = [];
  const plaintextCommands: string[] = [];
  const tlsCommands: string[] = [];
  const messages: string[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    let activeSocket: Socket | TLSSocket = socket;
    let isTls = false;
    let buffer = "";
    let inData = false;
    let body = "";
    const handleData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            messages.push(body);
            body = "";
            activeSocket.write("250 accepted\r\n");
          } else {
            body += line + "\n";
          }
          continue;
        }
        commands.push(line);
        if (isTls) tlsCommands.push(line);
        else plaintextCommands.push(line);
        if (line.toUpperCase() === "STARTTLS") {
          if (startTls && !isTls) {
            activeSocket.write("220 Ready to start TLS\r\n");
            activeSocket.removeListener("data", handleData);
            const tlsSocket = new TLSSocket(socket, {
              isServer: true,
              key: startTls.key,
              cert: startTls.cert,
            });
            sockets.add(tlsSocket);
            tlsSocket.on("error", () => {});
            tlsSocket.once("close", () => sockets.delete(tlsSocket));
            tlsSocket.on("data", handleData);
            activeSocket = tlsSocket;
            isTls = true;
          } else {
            activeSocket.write("502 STARTTLS not supported\r\n");
          }
        } else if (line.toUpperCase().startsWith("AUTH")) {
          if (acceptAuthPlain && line.includes(acceptAuthPlain)) {
            activeSocket.write("235 authenticated\r\n");
          } else {
            activeSocket.write(
              advertiseAuth ? "535 auth rejected\r\n" : "502 auth not implemented\r\n"
            );
          }
        } else if (line.startsWith("EHLO") || line.startsWith("HELO")) {
          if (startTls && !isTls) {
            activeSocket.write("250-capture.local\r\n250 STARTTLS\r\n");
          } else if (advertiseAuth) {
            activeSocket.write(`250-capture.local\r\n250 AUTH ${authMechanisms.join(" ")}\r\n`);
          } else {
            activeSocket.write("250 capture.local\r\n");
          }
        } else if (line.startsWith("MAIL FROM")) {
          activeSocket.write("250 sender ok\r\n");
        } else if (line.startsWith("RCPT TO")) {
          activeSocket.write("250 recipient ok\r\n");
        } else if (line === "DATA") {
          inData = true;
          activeSocket.write("354 send data\r\n");
        } else if (line === "QUIT") {
          activeSocket.end("221 bye\r\n");
        } else {
          activeSocket.write("250 ok\r\n");
        }
      }
    };
    socket.on("data", handleData);
    socket.write("220 capture.local ESMTP\r\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("SMTP capture server failed to bind");
  return { port: address.port, commands, plaintextCommands, tlsCommands, messages };
}

async function seedAdmin() {
  const id = randomUUID();
  const sessionId = randomUUID();
  userIds.push(id);
  const email = `admin-${id}@example.test`;
  await db.user.create({ data: { id, email, role: "ADMIN" } });
  await db.session.create({
    data: {
      id: sessionId,
      userId: id,
      expiresAt: new Date(Date.now() + 60_000),
      token: randomUUID(),
    },
  });
  adminAuth.value = { userId: id, sessionId };
  return { id, sessionId, email };
}

async function readDbMap() {
  const rows = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

it("completes anonymous SMTP recovery through an AUTH-advertising relay and rejects credential leaks", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("SMTP_HOST", "stale-env.invalid");
  vi.stubEnv("SMTP_USER", "stale-env-user");
  vi.stubEnv("SMTP_PASS", "stale-env-pass");

  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.create({ data: { key: "email_provider", value: "cloudflare" } });

  const { id } = await seedAdmin();
  const newEmail = `new-${id}@example.test`;

  const smtp = await startSmtpCaptureServer();
  const operator = issueOperatorCode();
  const session = await advance(new URLSearchParams({ operator }), "", false);
  const pending = await advance(
    new URLSearchParams({
      id,
      email: newEmail,
      provider: "smtp",
      from: "sender@example.test",
      host: "127.0.0.1",
      port: String(smtp.port),
      secure: "false",
      user: "",
      pass: "",
    }),
    session.token,
    false
  );

  expect(pending.status).toBe("");
  expect(smtp.messages).toHaveLength(1);
  expect(smtp.commands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);

  const proofMatch = smtp.messages[0].match(/confirmation code is (\d{8})\b/);
  expect(proofMatch).not.toBeNull();
  const done = await advance(new URLSearchParams({ proof: proofMatch![1] }), pending.token, false);
  expect(done.status).toBe("done");

  const dbMap = await readDbMap();
  expect(dbMap).toMatchObject({
    email_provider: "smtp",
    email_from: "sender@example.test",
    smtp_host: "127.0.0.1",
    smtp_port: String(smtp.port),
    smtp_secure: "false",
    smtp_auth_mode: "none",
    smtp_user: "",
    smtp_pass: "",
  });

  for (const mode of ["readiness", "runtime"] as const) {
    const resolved = resolveEffectiveDeliveryDetails(dbMap, process.env, { mode });
    expect(resolved.emailOperational).toBe(true);
    expect(resolved.smtpConfig).toEqual({
      host: "127.0.0.1",
      port: smtp.port,
      secure: false,
      user: "",
      pass: undefined,
    });
  }
  expect(emailConfig(dbMap).smtp).toEqual({
    host: "127.0.0.1",
    port: smtp.port,
    secure: false,
    user: "",
    pass: undefined,
  });

  // Negative control: plaintext relay never receives AUTH credentials, and TLS relay rejects them.
  const leakedPlainDetails = resolveEffectiveDeliveryDetails(
    {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "127.0.0.1",
      smtp_port: String(smtp.port),
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "leaked-user",
      smtp_pass: encryptConfig("leaked-pass"),
    },
    process.env,
    { mode: "runtime" }
  );
  await expect(deliver(leakedPlainDetails, newEmail, "87654321")).rejects.toThrow();
  expect(smtp.commands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);

  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  const tlsRelay = await startSmtpCaptureServer({ startTls: getTestTlsCert() });
  const leakedTlsDetails = resolveEffectiveDeliveryDetails(
    {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "127.0.0.1",
      smtp_port: String(tlsRelay.port),
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "leaked-user",
      smtp_pass: encryptConfig("leaked-pass"),
    },
    process.env,
    { mode: "runtime" }
  );
  await expect(deliver(leakedTlsDetails, newEmail, "87654321")).rejects.toThrow();
  expect(tlsRelay.plaintextCommands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(
    false
  );
  expect(tlsRelay.tlsCommands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(true);

  // Username-only edit through real preview/save after anonymous recovery must fail closed.
  const partialOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "127.0.0.1",
      smtp_port: String(smtp.port),
      smtp_secure: "false",
      smtp_user: "only-user",
      smtp_pass: "",
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  await seedAdmin();
  expect(await previewDelivery(partialOp)).toHaveProperty(
    "error",
    expect.stringMatching(/^(incompleteSmtpAuth|reenterSmtpPassword)$/)
  );
  expect(await readDbMap()).toMatchObject({ smtp_auth_mode: "none", smtp_user: "", smtp_pass: "" });

  // Legacy v2.2.1 empty credential rows inherit .env only for its configured host.
  const legacyMap = {
    email_provider: "smtp",
    smtp_host: "legacy.example.test",
    smtp_port: "587",
    smtp_user: "",
    smtp_pass: "",
  };
  expect(resolveEffectiveDeliveryDetails(legacyMap, process.env).smtpConfig).toBeNull();
  vi.stubEnv("SMTP_HOST", "legacy.example.test");
  for (const mode of ["readiness", "runtime"] as const) {
    const legacyResolved = resolveEffectiveDeliveryDetails(legacyMap, process.env, { mode });
    expect(legacyResolved.smtpConfig).toMatchObject({
      host: "legacy.example.test",
      user: "stale-env-user",
      pass: "stale-env-pass",
    });
  }
});

it("persists smtp_auth_mode=none when clearing explicit SMTP credentials instead of restoring .env", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("SMTP_HOST", "stale-env.invalid");
  vi.stubEnv("SMTP_USER", "stale-env-user");
  vi.stubEnv("SMTP_PASS", "stale-env-pass");

  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await seedAdmin();

  const authOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_user: "db-user",
      smtp_pass: "db-pass",
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  const authPreview = await previewDelivery(authOp);
  expect(authPreview?.blocked).toBe(0);
  expect(await configureGateway(authOp, authPreview!.revision)).toEqual({ ok: true });
  expect(await readDbMap()).toMatchObject({
    smtp_auth_mode: "credentials",
    smtp_user: "db-user",
  });

  // Explicit anonymous mode transitions away from explicit DB credentials without restoring .env.
  const clearOp = {
    type: "email",
    values: {
      ...authOp.values,
      smtp_auth_mode: "none" as const,
      smtp_user: "",
      smtp_pass: "",
    },
  };
  // Reject changing host while keeping masked DB password.
  expect(
    await previewDelivery({
      type: "email",
      values: {
        ...authOp.values,
        smtp_host: "evil.example.test",
        smtp_auth_mode: "credentials" as const,
        smtp_pass: "••••••••",
      },
    })
  ).toHaveProperty("error", expect.stringMatching(/^(incompleteSmtpAuth|reenterSmtpPassword)$/));
  expect((await readDbMap()).smtp_host).toBe("smtp.example.test");

  // Saving Cloudflare with blank SMTP fields preserves existing authenticated SMTP fallback.
  const cfOp = {
    type: "email",
    values: {
      email_provider: "cloudflare_api",
      email_from: "sender@example.test",
      smtp_host: "",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_user: "",
      smtp_pass: "",
      cloudflare_account_id: "a".repeat(32),
      cloudflare_api_token: "cf-fixture-token",
    },
  };
  const cfPreview = await previewDelivery(cfOp);
  expect(cfPreview?.blocked).toBe(0);
  expect(await configureGateway(cfOp, cfPreview!.revision)).toEqual({ ok: true });
  const afterCf = await readDbMap();
  expect(afterCf).toMatchObject({
    email_provider: "cloudflare_api",
    smtp_auth_mode: "credentials",
    smtp_host: "smtp.example.test",
    smtp_user: "db-user",
  });
  expect(decryptConfigStrict(afterCf.smtp_pass)).toBe("db-pass");

  const clearPreview = await previewDelivery(clearOp);
  expect(clearPreview?.blocked).toBe(0);
  expect(await configureGateway(clearOp, clearPreview!.revision)).toEqual({ ok: true });

  const afterClear = await readDbMap();
  expect(afterClear).toMatchObject({
    email_provider: "smtp",
    smtp_auth_mode: "none",
    smtp_user: "",
    smtp_pass: "",
  });
  for (const mode of ["readiness", "runtime"] as const) {
    const resolved = resolveEffectiveDeliveryDetails(afterClear, process.env, { mode });
    expect(resolved.emailOperational).toBe(true);
    expect(resolved.smtpConfig).toEqual({
      host: "smtp.example.test",
      port: 587,
      secure: false,
      user: "",
      pass: undefined,
    });
  }
  expect(emailConfig(afterClear).smtp).toEqual({
    host: "smtp.example.test",
    port: 587,
    secure: false,
    user: "",
    pass: undefined,
  });
});

it("surfaces inherited .env SMTP credentials for legacy empty rows and preserves them on From-address edits", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("SMTP_HOST", "legacy-env.example.test");
  vi.stubEnv("SMTP_PORT", "587");
  vi.stubEnv("SMTP_USER", "legacy-env-user");
  vi.stubEnv("SMTP_PASS", "legacy-env-pass");

  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "old@example.test" },
      { key: "smtp_host", value: "legacy-env.example.test" },
      { key: "smtp_port", value: "587" },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_user", value: "" },
      { key: "smtp_pass", value: "" },
    ],
  });
  const admin = await seedAdmin();
  adminAuth.value = { userId: admin.id, sessionId: admin.sessionId, email: admin.email } as {
    userId: string;
    sessionId: string;
  };

  const displayed = await getSystemConfig();
  expect(displayed.smtp_user).toBe("legacy-env-user");
  expect(displayed.smtp_pass).toBe("••••••••");

  const fromEditOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "updated@example.test",
      smtp_host: displayed.smtp_host,
      smtp_port: displayed.smtp_port,
      smtp_secure: displayed.smtp_secure,
      smtp_auth_mode: "credentials",
      smtp_user: displayed.smtp_user,
      smtp_pass: displayed.smtp_pass,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  const preview = await previewDelivery(fromEditOp);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(fromEditOp, preview!.revision)).toEqual({ ok: true });

  const afterFromEdit = await readDbMap();
  expect(afterFromEdit.email_from).toBe("updated@example.test");
  expect(afterFromEdit.smtp_auth_mode).toBeUndefined();
  expect(afterFromEdit.smtp_user).toBe("");
  for (const mode of ["readiness", "runtime"] as const) {
    const resolved = resolveEffectiveDeliveryDetails(afterFromEdit, process.env, { mode });
    expect(resolved.smtpValid).toBe(true);
    expect(resolved.smtpConfig).toMatchObject({
      host: "legacy-env.example.test",
      user: "legacy-env-user",
      pass: "legacy-env-pass",
    });
  }

  // Rotating .env credentials still takes effect because smtp_user was not pinned.
  vi.stubEnv("SMTP_USER", "rotated-env-user");
  vi.stubEnv("SMTP_PASS", "rotated-env-pass");
  expect(
    resolveEffectiveDeliveryDetails(afterFromEdit, process.env, { mode: "runtime" }).smtpConfig
  ).toMatchObject({
    host: "legacy-env.example.test",
    user: "rotated-env-user",
    pass: "rotated-env-pass",
  });

  // Legacy DB host differing from SMTP_HOST must NOT reuse .env SMTP_PASS in Save or Test Email.
  await db.systemConfig.update({
    where: { key: "smtp_host" },
    data: { value: "127.0.0.1" },
  });
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  const smtp = await startSmtpCaptureServer({ startTls: getTestTlsCert() });
  const customPort = String(smtp.port);
  const customDisplayed = await getSystemConfig();
  expect(customDisplayed.smtp_host).toBe("127.0.0.1");
  expect(customDisplayed.smtp_user).toBe("rotated-env-user");
  expect(customDisplayed.smtp_pass).toBe("••••••••");

  const differingHostSaveOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "custom-updated@example.test",
      smtp_host: customDisplayed.smtp_host,
      smtp_port: customPort,
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: customDisplayed.smtp_user,
      smtp_pass: customDisplayed.smtp_pass,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  expect(await previewDelivery(differingHostSaveOp)).toHaveProperty(
    "error",
    expect.stringMatching(/^(incompleteSmtpAuth|reenterSmtpPassword)$/)
  );

  const differingHostTest = await testEmailConfigAction({
    provider: "smtp",
    from: "custom-updated@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: customPort,
    smtpSecure: false,
    smtpUser: customDisplayed.smtp_user,
    smtpPass: customDisplayed.smtp_pass,
  });
  expect(differingHostTest.success).toBe(false);
  expect(smtp.commands).toEqual([]);

  // Matching SMTP_HOST succeeds over TLS without pinning smtp_user or smtp_host.
  vi.stubEnv("SMTP_HOST", "127.0.0.1");
  const matchingHostSaveOp = {
    ...differingHostSaveOp,
    values: { ...differingHostSaveOp.values, email_from: "matching-updated@example.test" },
  };
  const matchingPreview = await previewDelivery(matchingHostSaveOp);
  expect(matchingPreview?.blocked).toBe(0);
  expect(await configureGateway(matchingHostSaveOp, matchingPreview!.revision)).toEqual({
    ok: true,
  });
  const afterMatchingSave = await readDbMap();
  expect(afterMatchingSave.smtp_auth_mode).toBeUndefined();
  expect(afterMatchingSave.smtp_user).toBe("");

  const matchingHostTest = await testEmailConfigAction({
    provider: "smtp",
    from: "matching-updated@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: customPort,
    smtpSecure: false,
    smtpUser: customDisplayed.smtp_user,
    smtpPass: customDisplayed.smtp_pass,
  });
  expect(matchingHostTest.success).toBe(false);
  const expectedPlain = Buffer.from("\0rotated-env-user\0rotated-env-pass", "utf8").toString(
    "base64"
  );
  expect(smtp.plaintextCommands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  expect(smtp.tlsCommands.some((cmd) => cmd.includes(expectedPlain))).toBe(true);

  // Saving a NEW DB password explicitly persists smtp_host even when it matches SMTP_HOST.
  await db.systemConfig.deleteMany({ where: { key: "smtp_host" } });
  const newPassOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "matching-updated@example.test",
      smtp_host: "127.0.0.1",
      smtp_port: customPort,
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "explicit-db-user",
      smtp_pass: "explicit-db-pass",
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  const newPassPreview = await previewDelivery(newPassOp);
  expect(newPassPreview?.blocked).toBe(0);
  expect(await configureGateway(newPassOp, newPassPreview!.revision)).toEqual({ ok: true });
  const afterNewPass = await readDbMap();
  expect(afterNewPass.smtp_host).toBe("127.0.0.1");
  expect(decryptConfigStrict(afterNewPass.smtp_pass)).toBe("explicit-db-pass");
});

it("does not let a stale Cloudflare form overwrite newer active SMTP fallback credentials", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
      { key: "smtp_host", value: "fallback.example.test" },
      { key: "smtp_port", value: "587" },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_auth_mode", value: "credentials" },
      { key: "smtp_user", value: "new-user" },
      { key: "smtp_pass", value: encryptConfig("new-pass") },
    ],
  });
  await seedAdmin();

  const staleCloudflareOp = {
    type: "email",
    values: {
      email_provider: "cloudflare_api",
      email_from: "sender@example.test",
      smtp_host: "old-fallback.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_user: "old-user",
      smtp_pass: "",
      cloudflare_account_id: "a".repeat(32),
      cloudflare_api_token: "cf-token",
    },
  };
  const preview = await previewDelivery(staleCloudflareOp);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(staleCloudflareOp, preview!.revision)).toEqual({ ok: true });

  const after = await readDbMap();
  expect(after.email_provider).toBe("cloudflare_api");
  expect(after.smtp_host).toBe("fallback.example.test");
  expect(after.smtp_auth_mode).toBe("credentials");
  expect(after.smtp_user).toBe("new-user");
  expect(decryptConfigStrict(after.smtp_pass)).toBe("new-pass");
});

it("rejects blank smtp_host save that would silently rebind a configured legacy relay to SMTP_HOST", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("SMTP_HOST", "env-relay.example.test");
  vi.stubEnv("SMTP_USER", "env-user");
  vi.stubEnv("SMTP_PASS", "env-pass");
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
      { key: "smtp_host", value: "configured-relay.example.test" },
      { key: "smtp_port", value: "587" },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_user", value: "" },
      { key: "smtp_pass", value: "" },
    ],
  });
  await seedAdmin();

  const blankHostOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "updated@example.test",
      smtp_host: "",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_user: "",
      smtp_pass: "",
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  expect(await previewDelivery(blankHostOp)).toHaveProperty(
    "error",
    expect.stringMatching(/^(incompleteSmtpAuth|reenterSmtpPassword)$/)
  );
  expect((await readDbMap()).smtp_host).toBe("configured-relay.example.test");
});

it("pins the confirmed host of a legacy DB password and keeps using it when SMTP_HOST changes", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  const expectedPlain = Buffer.from("\0db-user\0db-pass", "utf8").toString("base64");
  const smtp = await startSmtpCaptureServer({
    startTls: getTestTlsCert(),
    acceptAuthPlain: expectedPlain,
  });
  const port = String(smtp.port);
  vi.stubEnv("SMTP_HOST", "127.0.0.1");
  vi.stubEnv("SMTP_PORT", port);
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "old@example.test" },
      { key: "smtp_port", value: port },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_user", value: "db-user" },
      { key: "smtp_pass", value: encryptConfig("db-pass") },
    ],
  });
  const admin = await seedAdmin();
  adminAuth.value = { userId: admin.id, sessionId: admin.sessionId, email: admin.email } as {
    userId: string;
    sessionId: string;
  };

  const displayed = await getSystemConfig();
  expect(displayed.smtp_host).toBe("127.0.0.1");
  expect(displayed.smtp_pass).toBe("••••••••");

  const fromOnlyOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "new@example.test",
      smtp_host: displayed.smtp_host,
      smtp_port: displayed.smtp_port,
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: displayed.smtp_user,
      smtp_pass: displayed.smtp_pass,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  const preview = await previewDelivery(fromOnlyOp);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(fromOnlyOp, preview!.revision)).toEqual({ ok: true });

  const after = await readDbMap();
  expect(after.email_from).toBe("new@example.test");
  expect(after.smtp_host).toBe("127.0.0.1");
  expect(decryptConfigStrict(after.smtp_pass)).toBe("db-pass");
  vi.stubEnv("SMTP_HOST", "rotated-relay.example.test");

  // Changed host is rejected without connecting.
  const wrongHostTest = await testEmailConfigAction({
    provider: "smtp",
    from: "new@example.test",
    smtpHost: "rotated-relay.example.test",
    smtpPort: port,
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "db-user",
    smtpPass: "••••••••",
  });
  expect(wrongHostTest.success).toBe(false);
  expect(smtp.commands).toEqual([]);

  // Matching effective host resolves the saved DB password and sends AUTH PLAIN over TLS only.
  const matchingHostTest = await testEmailConfigAction({
    provider: "smtp",
    from: "new@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: port,
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "db-user",
    smtpPass: "••••••••",
  });
  expect(matchingHostTest.success).toBe(true);
  await expect(
    sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
  ).resolves.toEqual({ status: "accepted" });
  expect(smtp.messages).toHaveLength(2);
  expect(smtp.plaintextCommands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  expect(smtp.tlsCommands.some((cmd) => cmd.includes(expectedPlain))).toBe(true);
});

it.each([
  {
    label: "a mismatched inherited password",
    host: "env-relay.example.test",
    user: "mailer",
    pass: "fixture-pass",
  },
  {
    label: "an inherited password without a username",
    host: "127.0.0.1",
    user: "",
    pass: "fixture-pass",
  },
  {
    label: "an inherited username without a password",
    host: "127.0.0.1",
    user: "mailer",
    pass: "",
  },
])("rejects $label across saved SMTP delivery and recovery", async ({ host, user, pass }) => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("SMTP_HOST", host);
  vi.stubEnv("SMTP_USER", user);
  vi.stubEnv("SMTP_PASS", pass);
  const smtp = await startSmtpCaptureServer({ startTls: getTestTlsCert() });
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
      { key: "smtp_host", value: "127.0.0.1" },
      { key: "smtp_port", value: String(smtp.port) },
      { key: "smtp_secure", value: "false" },
    ],
  });
  const map = await readDbMap();
  expect(
    resolveEffectiveDeliveryDetails(map, process.env, { mode: "readiness" }).emailOperational
  ).toBe(false);
  await expect(verifySavedSmtp()).resolves.toBe("configuration");
  await expect(
    sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
  ).rejects.toThrow();
  await expect(
    sendSavedEffectiveEmailTestNoFallback("admin@example.test", map, "en-US")
  ).resolves.toMatchObject({ success: false });

  const admin = await seedAdmin();
  const session = { userId: admin.id, sessionId: admin.sessionId, email: admin.email };
  adminAuth.value = session;
  const testResult = await testEmailConfigAction({
    provider: "smtp",
    from: "sender@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: String(smtp.port),
    smtpAuthMode: "credentials",
    smtpUser: user,
    smtpPass: pass ? "••••••••" : "",
  });
  expect(testResult.success).toBe(false);

  const operator = issueOperatorCode();
  const recovery = await advance(new URLSearchParams({ operator }), "", false);
  const result = await advance(
    new URLSearchParams({ id: admin.id, provider: "keep" }),
    recovery.token,
    false
  );
  expect(result.status).toBe("failed");
  expect(smtp.commands).toEqual([]);
  expect(smtp.messages).toEqual([]);
});

it("rejects Test Email when smtpAuthMode=credentials has blank fields without connecting", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  const smtp = await startSmtpCaptureServer();
  const admin = await seedAdmin();
  adminAuth.value = { userId: admin.id, sessionId: admin.sessionId, email: admin.email } as {
    userId: string;
    sessionId: string;
  };

  const res = await testEmailConfigAction({
    provider: "smtp",
    from: "sender@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: String(smtp.port),
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "",
    smtpPass: "",
  });
  expect(res.success).toBe(false);
  expect(smtp.commands).toEqual([]);
});

it("does not let a stale SMTP form overwrite inactive Cloudflare settings", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
      { key: "smtp_host", value: "relay.example.test" },
      { key: "smtp_port", value: "587" },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_auth_mode", value: "none" },
      { key: "cloudflare_account_id", value: "a".repeat(32) },
      { key: "cloudflare_api_token", value: encryptConfig("current-cf-token") },
    ],
  });
  await seedAdmin();

  const staleSmtpOp = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "relay.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "none",
      smtp_user: "",
      smtp_pass: "",
      cloudflare_account_id: "b".repeat(32),
      cloudflare_api_token: "••••••••",
    },
  };
  const preview = await previewDelivery(staleSmtpOp);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(staleSmtpOp, preview!.revision)).toEqual({ ok: true });

  const after = await readDbMap();
  expect(after.cloudflare_account_id).toBe("a".repeat(32));
  expect(decryptConfigStrict(after.cloudflare_api_token)).toBe("current-cf-token");
});

it("enforces TLS and advertised AUTH across Test Email, saved mail, and recovery while preserving spaced passwords", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  const spacedPass = "  spaced pass  ";
  const expectedPlain = Buffer.from(`\0relay-user\0${spacedPass}`, "utf8").toString("base64");
  const admin = await seedAdmin();
  adminAuth.value = { userId: admin.id, sessionId: admin.sessionId, email: admin.email } as {
    userId: string;
    sessionId: string;
  };
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });

  const saveSmtpRows = async (port: number) => {
    await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
    await db.systemConfig.createMany({
      data: [
        { key: "email_provider", value: "smtp" },
        { key: "email_from", value: "sender@example.test" },
        { key: "smtp_host", value: "127.0.0.1" },
        { key: "smtp_port", value: String(port) },
        { key: "smtp_secure", value: "false" },
        { key: "smtp_auth_mode", value: "credentials" },
        { key: "smtp_user", value: "relay-user" },
        { key: "smtp_pass", value: encryptConfig(spacedPass) },
      ],
    });
  };

  // 1. Plaintext relays (with and without AUTH advertised) receive zero AUTH/credential bytes across all 3 paths.
  for (const advertiseAuth of [false, true]) {
    const plainRelay = await startSmtpCaptureServer({ advertiseAuth });
    await saveSmtpRows(plainRelay.port);
    const details = resolveEffectiveDeliveryDetails(await readDbMap(), process.env, {
      mode: "runtime",
    });

    const testRes = await testEmailConfigAction({
      provider: "smtp",
      from: "sender@example.test",
      smtpHost: "127.0.0.1",
      smtpPort: String(plainRelay.port),
      smtpSecure: false,
      smtpAuthMode: "credentials",
      smtpUser: "relay-user",
      smtpPass: spacedPass,
    });
    expect(testRes.success).toBe(false);
    await expect(
      sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
    ).rejects.toThrow();
    await expect(deliver(details, "user@example.test", "12345678")).rejects.toThrow();

    expect(plainRelay.messages).toEqual([]);
    expect(plainRelay.commands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);
    expect(plainRelay.commands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  }

  // 2. STARTTLS relay that omits AUTH fails all 3 paths after TLS upgrade with zero AUTH/credential bytes.
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  const tlsNoAuth = await startSmtpCaptureServer({
    advertiseAuth: false,
    startTls: getTestTlsCert(),
  });
  await saveSmtpRows(tlsNoAuth.port);
  const tlsNoAuthDetails = resolveEffectiveDeliveryDetails(await readDbMap(), process.env, {
    mode: "runtime",
  });

  const noAuthTest = await testEmailConfigAction({
    provider: "smtp",
    from: "sender@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: String(tlsNoAuth.port),
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "relay-user",
    smtpPass: spacedPass,
  });
  expect(noAuthTest.success).toBe(false);
  await expect(
    sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
  ).rejects.toThrow();
  await expect(deliver(tlsNoAuthDetails, "user@example.test", "12345678")).rejects.toThrow();

  expect(tlsNoAuth.messages).toEqual([]);
  expect(tlsNoAuth.commands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);
  expect(tlsNoAuth.commands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  expect(tlsNoAuth.tlsCommands.some((cmd) => cmd.startsWith("EHLO"))).toBe(true);

  // 3. STARTTLS + AUTH PLAIN relay succeeds across all 3 paths, authenticating only inside TLS.
  const tlsAuth = await startSmtpCaptureServer({
    advertiseAuth: true,
    startTls: getTestTlsCert(),
    acceptAuthPlain: expectedPlain,
  });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  const op = {
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "sender@example.test",
      smtp_host: "127.0.0.1",
      smtp_port: String(tlsAuth.port),
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "relay-user",
      smtp_pass: spacedPass,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  };
  const preview = await previewDelivery(op);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(op, preview!.revision)).toEqual({ ok: true });
  expect(decryptConfigStrict((await readDbMap()).smtp_pass)).toBe(spacedPass);

  const okTest = await testEmailConfigAction({
    provider: "smtp",
    from: "sender@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: String(tlsAuth.port),
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "relay-user",
    smtpPass: spacedPass,
  });
  expect(okTest).toEqual({ success: true });
  await expect(
    sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
  ).resolves.toEqual({ status: "accepted" });
  const tlsAuthDetails = resolveEffectiveDeliveryDetails(await readDbMap(), process.env, {
    mode: "runtime",
  });
  await expect(deliver(tlsAuthDetails, "user@example.test", "12345678")).resolves.toBeUndefined();

  expect(tlsAuth.messages).toHaveLength(3);
  expect(tlsAuth.plaintextCommands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);
  expect(tlsAuth.plaintextCommands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  // 4 TLS AUTH PLAIN exchanges: test verify() + test sendMail() + sendMagicLinkEmail + recovery deliver().
  expect(tlsAuth.tlsCommands.filter((cmd) => cmd.includes(expectedPlain))).toHaveLength(4);
});

it("rejects STARTTLS relay advertising only XOAUTH2 across Test Email, saved mail, and recovery", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  const expectedPlain = Buffer.from("\0relay-user\0xoauth-secret", "utf8").toString("base64");
  const xoauthOnly = await startSmtpCaptureServer({
    advertiseAuth: true,
    authMechanisms: ["XOAUTH2"],
    startTls: getTestTlsCert(),
  });
  const admin = await seedAdmin();
  adminAuth.value = { userId: admin.id, sessionId: admin.sessionId, email: admin.email } as {
    userId: string;
    sessionId: string;
  };
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
      { key: "smtp_host", value: "127.0.0.1" },
      { key: "smtp_port", value: String(xoauthOnly.port) },
      { key: "smtp_secure", value: "false" },
      { key: "smtp_auth_mode", value: "credentials" },
      { key: "smtp_user", value: "relay-user" },
      { key: "smtp_pass", value: encryptConfig("xoauth-secret") },
    ],
  });
  const details = resolveEffectiveDeliveryDetails(await readDbMap(), process.env, {
    mode: "runtime",
  });

  const testRes = await testEmailConfigAction({
    provider: "smtp",
    from: "sender@example.test",
    smtpHost: "127.0.0.1",
    smtpPort: String(xoauthOnly.port),
    smtpSecure: false,
    smtpAuthMode: "credentials",
    smtpUser: "relay-user",
    smtpPass: "xoauth-secret",
  });
  expect(testRes.success).toBe(false);
  await expect(
    sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
  ).rejects.toThrow();
  await expect(deliver(details, "user@example.test", "12345678")).rejects.toThrow();

  expect(xoauthOnly.messages).toEqual([]);
  expect(xoauthOnly.commands.some((cmd) => cmd.toUpperCase().startsWith("AUTH"))).toBe(false);
  expect(xoauthOnly.commands.some((cmd) => cmd.includes(expectedPlain))).toBe(false);
  expect(xoauthOnly.tlsCommands.some((cmd) => cmd.startsWith("EHLO"))).toBe(true);
});

it("rejects blank Cloudflare token account change under PostgreSQL when CLOUDFLARE_API_TOKEN is set", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "a".repeat(32));
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "env-cf-token");
  originalConfig = await db.systemConfig.findMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.deleteMany({ where: { key: { in: SMTP_KEYS } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "cloudflare_api" },
      { key: "email_from", value: "sender@example.test" },
    ],
  });
  await seedAdmin();

  const reboundOp = {
    type: "email",
    values: {
      email_provider: "cloudflare_api",
      email_from: "sender@example.test",
      smtp_host: "",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_user: "",
      smtp_pass: "",
      cloudflare_account_id: "b".repeat(32),
      cloudflare_api_token: "",
    },
  };
  expect(await previewDelivery(reboundOp)).toEqual({ error: "reenterCloudflareApiToken" });
  expect((await readDbMap()).cloudflare_account_id).toBeUndefined();
});

it("returns success with welcomeEmailSent=false when welcomeReference insert fails after user creation", async () => {
  await seedAdmin();
  const email = `ref-fail-${randomUUID()}@example.test`;
  const spy = vi
    .spyOn(db.welcomeReference, "create")
    .mockRejectedValueOnce(new Error("induced welcomeReference failure"));
  try {
    const res = await createAdminUser({ email, role: "GUEST" });
    expect(res).toEqual({ success: true, welcomeEmailSent: false });
    const created = await db.user.findUnique({ where: { email } });
    expect(created).not.toBeNull();
    if (created) userIds.push(created.id);
  } finally {
    spy.mockRestore();
  }
});
