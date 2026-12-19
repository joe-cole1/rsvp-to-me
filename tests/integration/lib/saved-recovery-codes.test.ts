import { upgradeSection } from "@/tests/integration/helpers/v3-upgrade";
// Recovery codes saved in advance (#1050, ADR 0011) against PostgreSQL: atomic
// single use, replacement and everything that ends a code.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { confirmRecoveryCodes, createRecoveryCodes } from "@/app/actions/recovery-codes";
import { updateUserRole } from "@/app/actions/admin/users";
import { performImmediateUserDeletion, scheduleUserDeletion } from "@/lib/account-deletion";
import { purgeNotificationChallenges } from "@/lib/notifications/lifecycle";
import { advance, view } from "@/lib/recovery/flow";
import { deliver } from "@/lib/recovery/delivery";
import { issueOperatorCode, readGrant } from "@/lib/recovery/grant";
import { codesPerSet, savedCodes, savedCodeStatus } from "@/lib/recovery/saved-codes";

const m = vi.hoisted(() => ({ session: vi.fn(), enqueue: vi.fn(), ip: vi.fn() }));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: m.session,
}));
vi.mock("@/lib/login-delivery", () => ({ enqueue: m.enqueue, enqueueProof: vi.fn() }));
vi.mock("@/lib/recovery/delivery", () => ({ deliver: vi.fn() }));
vi.mock("@/lib/clientIp", () => ({
  getClientIp: m.ip,
  isTrustedIpConfigured: () => !!process.env.TRUSTED_IP_HEADER,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getRequestLocale: async () => "en-US",
  getRequestTranslator: async () => (key: string) => key,
}));

let temp = "";
const users: string[] = [];
const settings = ["email_provider", "email_from"];
let original: { key: string; value: string }[] = [];
beforeEach(async () => {
  temp = mkdtempSync(join(tmpdir(), "rsvp-saved-codes-"));
  vi.stubEnv("TMPDIR", temp);
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  vi.stubEnv("SMTP_HOST", "test.invalid");
  vi.stubEnv("SMTP_PORT", "587");
  vi.stubEnv("SMTP_USER", "");
  original = await db.systemConfig.findMany({ where: { key: { in: settings } } });
  await db.systemConfig.deleteMany({ where: { key: { in: settings } } });
  await db.systemConfig.createMany({
    data: [
      { key: "email_provider", value: "smtp" },
      { key: "email_from", value: "sender@example.test" },
    ],
  });
});
afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: users.splice(0) } } });
  await db.systemConfig.deleteMany({ where: { key: { in: settings } } });
  if (original.length) await db.systemConfig.createMany({ data: original });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  rmSync(temp, { recursive: true, force: true });
});

async function admin(authenticatedAt = new Date()) {
  const id = randomUUID();
  users.push(id);
  await db.user.create({ data: { id, email: id + "@example.test", role: "ADMIN" } });
  const method = await db.signInMethod.findFirstOrThrow({ where: { userId: id } });
  await db.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: new Date() } });
  const session = await db.session.create({
    data: {
      userId: id,
      methodId: method.id,
      authenticatedAt,
      expiresAt: new Date(Date.now() + 60000),
      token: randomUUID(),
    },
  });
  return { id, sessionId: session.id };
}
type Admin = Awaited<ReturnType<typeof admin>>;
const as = ({ id, sessionId }: Admin) =>
  m.session.mockResolvedValue({ userId: id, sessionId, role: "ADMIN", email: "" });
async function pending(owner: Admin) {
  as(owner);
  const result = await createRecoveryCodes();
  if (result.state !== "codes") throw Error(result.state);
  return result;
}
async function codes(owner: Admin) {
  const set = await pending(owner);
  expect(await confirmRecoveryCodes(set.setId)).toEqual({ state: "done" });
  return set.codes;
}
const use = (code: string) =>
  advance(new URLSearchParams({ operator: code }), "", false, savedCodes);
const redeem = (code: string) => savedCodes.redeem(savedCodes.parse(code)!);
const remaining = async (owner: Admin) => (await savedCodeStatus(owner.id)).remaining;

describe("creating codes", () => {
  it("requires a live administrator session and a fresh identity check", async () => {
    m.session.mockResolvedValue(null);
    expect(await createRecoveryCodes()).toEqual({ state: "error" });
    const stale = await admin(new Date(Date.now() - 16 * 60 * 1000));
    as(stale);
    expect(await createRecoveryCodes()).toEqual({ state: "identity" });
    // The cookie's role is not enough: the database decides.
    const demoted = await admin();
    await db.user.update({ where: { id: demoted.id }, data: { role: "HOST" } });
    as(demoted);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await createRecoveryCodes()).toEqual({ state: "error" });
    expect(await db.adminRecoveryCode.count({ where: { userId: { in: users } } })).toBe(0);
  });

  it("stores no usable code and notifies the owner once the set is confirmed", async () => {
    const owner = await admin();
    const set = await pending(owner);
    expect(new Set(set.codes).size).toBe(codesPerSet);
    expect(m.enqueue).not.toHaveBeenCalled();
    const stored = JSON.stringify(await db.adminRecoveryCode.findMany());
    for (const code of set.codes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replaceAll("-", ""));
    }
    await confirmRecoveryCodes(set.setId);
    expect(m.enqueue).toHaveBeenCalledOnce();
    expect(m.enqueue.mock.calls[0][0]).toMatchObject({
      userId: owner.id,
      notice: "recoveryCreated",
    });
  });

  it("keeps the previous set until the new one is confirmed, then ends it", async () => {
    const owner = await admin();
    const [first, second] = await codes(owner);
    const next = await pending(owner);
    expect(await redeem(next.codes[0])).toBeNull();
    expect(await redeem(first)).toBe(owner.id);
    await confirmRecoveryCodes(next.setId);
    expect(await redeem(second)).toBeNull();
    expect(await redeem(next.codes[0])).toBe(owner.id);
    // A repeated confirmation cannot bring a spent code back.
    m.enqueue.mockClear();
    expect(await confirmRecoveryCodes(next.setId)).toEqual({ state: "done" });
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(await redeem(next.codes[0])).toBeNull();
  });

  it("does not confirm another administrator's set", async () => {
    const owner = await admin();
    const set = await pending(owner);
    as(await admin());
    expect(await confirmRecoveryCodes(set.setId)).toEqual({ state: "invalid" });
    expect(await redeem(set.codes[0])).toBeNull();
  });
});

describe("using a code", () => {
  it("lets exactly one of many concurrent requests in", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    const results = await Promise.all(Array.from({ length: 6 }, () => redeem(code)));
    expect(results.filter(Boolean)).toEqual([owner.id]);
    expect(await remaining(owner)).toBe(codesPerSet - 1);
  });

  it("opens only the wizard, tells every administrator and logs no code", async () => {
    const owner = await admin();
    const other = await admin();
    const [code] = await codes(owner);
    m.enqueue.mockClear();
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sessions = await db.session.count();
    // As typed from paper: lower case and spaces.
    const opened = await use(code.toLowerCase().replaceAll("-", " "));
    expect(opened.status).toBe("");
    expect((await view(opened.token, false))?.stage).toBe("choose");
    expect(await view(opened.token, true)).toBeNull();
    expect(await db.session.count()).toBe(sessions);
    const told = m.enqueue.mock.calls.map(([message]) => message);
    for (const { id } of [owner, other])
      expect(told).toContainEqual(expect.objectContaining({ userId: id, notice: "recoveryUsed" }));
    const lines = log.mock.calls.join("\n");
    expect(lines).toContain("admin.recovery.code_used");
    expect(lines).not.toContain(code);
    expect(lines).not.toContain(owner.id);
    expect((await savedCodeStatus(other.id)).lastUsedAt).toBeInstanceOf(Date);
    expect((await use(code)).status).toBe("expired");
  });

  it("is refused during a paused upgrade without spending the code", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    const form = new URLSearchParams({ operator: code });
    expect((await advance(form, "", true)).status).toBe("expired");
    expect((await advance(form, "", true, savedCodes)).status).toBe("expired");
    expect(await remaining(owner)).toBe(codesPerSet);
  });

  it("does not spend a code when recovery storage is unusable", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    const blocked = join(temp, "file");
    writeFileSync(blocked, "");
    vi.stubEnv("TMPDIR", blocked);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await use(code)).status).toBe("storage");
    expect(await remaining(owner)).toBe(codesPerSet);
  });

  it("limits each client before the shared limit when its address is trusted", async () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
    m.ip.mockResolvedValue(randomUUID());
    for (let n = 0; n < 10; n++) expect(await savedCodes.allowed()).toBe(true);
    const owner = await admin();
    const [code] = await codes(owner);
    expect((await use(code)).status).toBe("blocked");
    expect(await remaining(owner)).toBe(codesPerSet);
    m.ip.mockResolvedValue(randomUUID());
    expect((await use(code)).status).toBe("");
  });
});

describe("ending codes", () => {
  it("ends them with the administrator role, even if the role returns", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    as(await admin());
    await updateUserRole(owner.id, "HOST");
    expect(await redeem(code)).toBeNull();
    await updateUserRole(owner.id, "ADMIN");
    expect(await redeem(code)).toBeNull();
  });

  it("never lets a use and a role change both win", async () => {
    const owner = await admin();
    const set = await codes(owner);
    as(await admin());
    const [used] = await Promise.all([redeem(set[0]), updateUserRole(owner.id, "HOST")]);
    expect([owner.id, null]).toContain(used);
    expect(await redeem(set[1])).toBeNull();
    expect(await db.adminRecoveryCode.count({ where: { userId: owner.id, usedAt: null } })).toBe(0);
  });

  it("ends them when deletion is scheduled and keeps only the record of use", async () => {
    const owner = await admin();
    const set = await codes(owner);
    expect(await redeem(set[0])).toBe(owner.id);
    await scheduleUserDeletion(owner.id);
    expect(await redeem(set[1])).toBeNull();
    await performImmediateUserDeletion(owner.id);
    const left = await db.adminRecoveryCode.findMany({ where: { userId: owner.id } });
    expect(left.map((row) => !!row.usedAt)).toEqual([true]);
  });

  it("ends them when the encryption key changes", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    vi.stubEnv("SESSION_SECRET", randomUUID() + randomUUID());
    expect(await remaining(owner)).toBe(codesPerSet);
    vi.stubEnv("ENCRYPTION_KEY", randomUUID());
    expect(await remaining(owner)).toBe(0);
    expect(await redeem(code)).toBeNull();
  });

  it("ends every code in a restored dump, including spent ones", async () => {
    const owner = await admin();
    const [code] = await codes(owner);
    const backup = await db.adminRecoveryCode.findMany();
    // The dump was taken before this use.
    expect(await redeem(code)).toBe(owner.id);
    // Restoring a dump recreates the table and loads its rows.
    const migration = upgradeSection(
      "Administrator recovery codes",
      "Routing, reminder history and guarded removal of legacy storage"
    );
    await db.$executeRawUnsafe('DROP TABLE "AdminRecoveryCode"');
    for (const statement of migration.replace(/^--.*$/gm, "").split(";"))
      if (statement.trim()) await db.$executeRawUnsafe(statement);
    await db.adminRecoveryCode.createMany({ data: backup });
    expect(await redeem(code)).toBeNull();
    expect(await remaining(owner)).toBe(0);
    // A new set works in the restored database.
    const [fresh] = await codes(owner);
    expect(await redeem(fresh)).toBe(owner.id);
  });

  it("forgets unconfirmed codes after a day and used ones after 90 days", async () => {
    const owner = await admin();
    const set = await codes(owner);
    await redeem(set[0]);
    await pending(owner);
    const day = 24 * 60 * 60 * 1000;
    const count = () => db.adminRecoveryCode.count({ where: { userId: owner.id } });
    expect(await count()).toBe(2 * codesPerSet);
    await purgeNotificationChallenges(new Date(Date.now() + 2 * day));
    expect(await count()).toBe(codesPerSet);
    await purgeNotificationChallenges(new Date(Date.now() + 91 * day));
    expect(await count()).toBe(codesPerSet - 1);
  });
});

describe("finishing the wizard", () => {
  async function confirm(token: string, target: Admin) {
    const form = { id: target.id, email: "new-" + target.id + "@example.test", provider: "keep" };
    const sent = await advance(new URLSearchParams(form), token, false, savedCodes);
    expect(sent.status).toBe("");
    const proof = vi.mocked(deliver).mock.calls.at(-1)![2];
    return () => advance(new URLSearchParams({ proof }), sent.token, false, savedCodes);
  }

  it("repairs the account, ends its other codes and repeats the notice", async () => {
    const owner = await admin();
    const other = await admin();
    const set = await codes(owner);
    const kept = await codes(other);
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const finish = await confirm((await use(set[0])).token, owner);
    m.enqueue.mockClear();
    expect((await finish()).status).toBe("done");
    expect(m.enqueue.mock.calls.map(([message]) => message.userId)).toContain(other.id);
    expect(log.mock.calls.join("\n")).toMatch(/admin\.recovery\.completed.*"proof":"saved"/);
    expect(await db.session.count({ where: { userId: owner.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).role).toBe("ADMIN");
    expect(await redeem(set[1])).toBeNull();
    expect(await redeem(kept[0])).toBe(other.id);
  });

  it("stops if the code's owner loses the role before confirming", async () => {
    const owner = await admin();
    const target = await admin();
    const [code] = await codes(owner);
    const finish = await confirm((await use(code)).token, target);
    as(target);
    await updateUserRole(owner.id, "HOST");
    expect((await finish()).status).toBe("stale");
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).email).toBe(
      target.id + "@example.test"
    );
  });

  it("leaves server codes working as before", async () => {
    const owner = await admin();
    const server = issueOperatorCode();
    expect(savedCodes.parse(server)).toBeNull();
    const opened = await use(server);
    expect(readGrant(opened.token)?.issuer).toBeUndefined();
    const finish = await confirm(opened.token, owner);
    m.enqueue.mockClear();
    expect((await finish()).status).toBe("done");
    expect(m.enqueue).not.toHaveBeenCalled();
  });
});
