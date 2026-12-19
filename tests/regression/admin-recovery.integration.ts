// Root cause: the v3 guard stopped Docker before an admin with retired mail
// could reach settings. The wizard must also work after the schema upgrade.
import { randomUUID } from "node:crypto";
import { it, expect, vi, afterEach } from "vitest";
import { db } from "@/lib/db";
import { advance, view } from "@/lib/recovery/flow";
import { issueOperatorCode, readGrant } from "@/lib/recovery/grant";
import { deliver } from "@/lib/recovery/delivery";
import { decryptConfigStrict } from "@/lib/crypto";
vi.mock("@/lib/recovery/delivery", () => ({ deliver: vi.fn() }));
const ids: string[] = [];
const keys = ["email_provider", "email_from", "cloudflare_api_token", "cloudflare_account_id"];
let original: { key: string; value: string }[] = [];
afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.systemConfig.deleteMany({ where: { key: { in: keys } } });
  if (original.length) await db.systemConfig.createMany({ data: original });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
async function fixture() {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  original = await db.systemConfig.findMany({ where: { key: { in: keys } } });
  await db.systemConfig.deleteMany({ where: { key: { in: keys } } });
  await db.systemConfig.create({ data: { key: "email_provider", value: "cloudflare" } });
  const id = randomUUID(),
    other = randomUUID();
  ids.push(id, other);
  const email = id + "@example.test",
    occupied = other + "@example.test";
  await db.user.createMany({
    data: [
      { id, email, role: "ADMIN" },
      { id: other, email: occupied, role: "HOST" },
    ],
  });
  await db.session.create({
    data: { userId: id, expiresAt: new Date(Date.now() + 60000), token: randomUUID() },
  });
  const operator = issueOperatorCode();
  const session = await advance(new URLSearchParams({ operator }), "", false);
  const fields = {
    id,
    email: "new-" + email,
    provider: "cloudflare_api",
    account: "a".repeat(32),
    from: "sender@example.test",
    token: randomUUID(),
  };
  return { fields, email, occupied, operator, session, other };
}
it("requires console and mailbox proof, consumes each once and preserves unrelated methods", async () => {
  const { fields, operator, session } = await fixture();
  expect(await view("", false)).toBeNull();
  expect(readGrant(operator)).toBeNull();
  expect((await advance(new URLSearchParams({ operator }), "", false)).token).toBe("");
  expect((await view(session.token, false))?.stage).toBe("choose");
  const pending = await advance(new URLSearchParams(fields), session.token, false);
  expect(deliver).toHaveBeenCalledOnce();
  const proof = vi.mocked(deliver).mock.calls[0][2];
  const wrong = await advance(new URLSearchParams({ proof: "00000000" }), pending.token, false);
  expect(wrong.status).toBe("incorrect");
  expect(await db.session.count({ where: { userId: fields.id } })).toBe(1);
  const complete = () => advance(new URLSearchParams({ proof }), wrong.token, false);
  expect((await Promise.all([complete(), complete()])).map((r) => r.status).sort()).toEqual([
    "done",
    "expired",
  ]);
  expect(await db.session.count({ where: { userId: fields.id } })).toBe(0);
  expect(
    await db.signInMethod.count({
      where: { userId: fields.id, service: "email", revokedAt: { not: null } },
    })
  ).toBe(1);
  const user = await db.user.findUniqueOrThrow({
    where: { id: fields.id },
    include: { methods: { where: { revokedAt: null }, include: { delivery: true } } },
  });
  expect(user.email).toBe(fields.email);
  expect(user.methods[0].delivery?.destination).toBe(fields.email);
  expect(user.methods[0].verifiedAt).toBeTruthy();
  expect(
    decryptConfigStrict(
      (await db.systemConfig.findUniqueOrThrow({ where: { key: "cloudflare_api_token" } })).value
    )
  ).toBe(fields.token);
});
it("repairs a lost mailbox with the existing provider and preserves other methods", async () => {
  const { fields, session } = await fixture();
  await db.systemConfig.update({ where: { key: "email_provider" }, data: { value: "smtp" } });
  vi.stubEnv("SMTP_HOST", "test.invalid");
  vi.stubEnv("SMTP_USER", "");
  vi.stubEnv("SMTP_PORT", "587");
  await db.user.update({ where: { id: fields.id }, data: { phone: "+15550123459" } });
  const otherMethod = await db.signInMethod.findFirstOrThrow({
    where: { userId: fields.id, service: "sms" },
  });
  const pending = await advance(
    new URLSearchParams({ id: fields.id, email: fields.email, provider: "keep" }),
    session.token,
    false
  );
  const proof = vi.mocked(deliver).mock.calls[0][2];
  expect((await advance(new URLSearchParams({ proof }), pending.token, false)).status).toBe("done");
  expect(
    (await db.systemConfig.findUniqueOrThrow({ where: { key: "email_provider" } })).value
  ).toBe("smtp");
  expect(await db.signInMethod.findUnique({ where: { id: otherMethod.id } })).toEqual(otherMethod);
});
it("rejects occupied destinations, non-admin targets, failed delivery and stale settings", async () => {
  const { fields, session, other, occupied, email } = await fixture();
  let token = session.token;
  for (const invalid of [
    { ...fields, email: occupied.toUpperCase() },
    { ...fields, id: other },
  ]) {
    const result = await advance(new URLSearchParams(invalid), token, false);
    expect(result.status).toBe("failed");
    token = result.token;
  }
  expect(deliver).not.toHaveBeenCalled();
  vi.mocked(deliver).mockRejectedValueOnce(Error("delivery"));
  const failed = await advance(new URLSearchParams(fields), token, false);
  expect(failed.status).toBe("failed");
  const pending = await advance(new URLSearchParams(fields), failed.token, false);
  const proof = vi.mocked(deliver).mock.calls[1][2];
  await db.systemConfig.create({ data: { key: "email_from", value: "different@example.test" } });
  expect((await advance(new URLSearchParams({ proof }), pending.token, false)).status).toBe(
    "stale"
  );
  expect((await db.user.findUniqueOrThrow({ where: { id: fields.id } })).email).toBe(email);
  expect(await db.session.count({ where: { userId: fields.id } })).toBe(1);
});
