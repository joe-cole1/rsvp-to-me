import { db } from "@/lib/db";

const realAdminWhere = { role: "ADMIN", id: { not: "system" } } as const;

export function matchesInitialAdminEmail(email?: string | null): boolean {
  const configured = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
  return !!configured && !!email && email.trim().toLowerCase() === configured;
}

export async function hasRealAdmin(): Promise<boolean> {
  return (await db.user.count({ where: realAdminWhere })) > 0;
}
