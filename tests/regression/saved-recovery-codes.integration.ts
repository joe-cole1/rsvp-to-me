// Root cause: confirming a set of saved recovery codes (#1050) twice reported a
// failure although the set was active, so a retry after a lost response could not
// settle it. Deleting a code's owner also deleted the record that the code was
// used, so whoever used a stolen code could clear the warning in Admin → Overview.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { performImmediateUserDeletion } from "@/lib/account-deletion";
import { confirmSet, createSet, savedCodes, savedCodeStatus } from "@/lib/recovery/saved-codes";

vi.mock("@/lib/login-delivery", () => ({ enqueue: vi.fn() }));

const users: string[] = [];
beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: users.splice(0) } } });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function admin() {
  const id = randomUUID();
  users.push(id);
  await db.user.create({ data: { id, email: id + "@example.test", role: "ADMIN" } });
  return id;
}
const create = (id: string) => db.$transaction((tx) => createSet(tx, id));
const confirm = (id: string, setId: string) => db.$transaction((tx) => confirmSet(tx, id, setId));
const redeem = (code: string) => savedCodes.redeem(savedCodes.parse(code)!);

it("accepts a repeated confirmation only while that set is the active one", async () => {
  const id = await admin();
  const first = await create(id);
  expect(await confirm(id, first.setId)).toBe("confirmed");
  expect(await redeem(first.codes[0])).toBe(id);
  expect(await confirm(id, first.setId)).toBe("active");
  // Repeating it brings back no spent code.
  expect(await redeem(first.codes[0])).toBeNull();
  expect((await savedCodeStatus(id)).remaining).toBe(4);

  const second = await create(id);
  expect(await confirm(id, second.setId)).toBe("confirmed");
  expect(await confirm(id, first.setId)).toBeNull();
  expect(await confirm(await admin(), second.setId)).toBeNull();
});

it("still shows that a code was used after its owner's account is deleted", async () => {
  const owner = await admin();
  const other = await admin();
  const { setId, codes } = await create(owner);
  await confirm(owner, setId);
  expect(await redeem(codes[0])).toBe(owner);
  const { lastUsedAt } = await savedCodeStatus(other);
  expect(lastUsedAt).toBeInstanceOf(Date);

  await performImmediateUserDeletion(owner);

  expect((await savedCodeStatus(other)).lastUsedAt).toEqual(lastUsedAt);
  expect(await db.adminRecoveryCode.count({ where: { userId: owner, usedAt: null } })).toBe(0);
  for (const code of codes) expect(await redeem(code)).toBeNull();
});
