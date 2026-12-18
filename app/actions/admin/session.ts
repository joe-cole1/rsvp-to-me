// Not a "use server" file: this helper must never be invocable from the browser.
import type { assertAdmin } from "@/lib/auth-guards";
import { lockLoginConfig } from "@/lib/login-controls";
import type { Tx } from "@/lib/login-methods";

type Admin = Awaited<ReturnType<typeof assertAdmin>>;

/**
 * Take the exclusive sign-in configuration lock that proof and enrollment flows
 * share, then confirm inside the same transaction that the administrator's session
 * is still live. Read mutable configuration only after this returns true.
 */
export async function lockAndRecheckAdmin(tx: Tx, admin: Admin): Promise<boolean> {
  await lockLoginConfig(tx);
  if (!admin.sessionId) return false;
  const live = await tx.session.findFirst({
    where: {
      id: admin.sessionId,
      userId: admin.userId,
      expiresAt: { gt: new Date() },
      user: { role: "ADMIN", deletedAt: null, deletionScheduledAt: null },
    },
    select: { id: true },
  });
  return !!live;
}
