import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SESSION_TTL, writeSessionCookie, type SessionData } from "@/lib/session";

export async function createSession(data: Omit<SessionData, "sessionId">): Promise<void> {
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL * 1000);

  await db.session.create({
    data: {
      id: sessionId,
      token: sessionId,
      userId: data.userId,
      expiresAt,
    },
  });

  await writeSessionCookie({ ...data, sessionId });
}

export async function revokeUserSessions(userId: string): Promise<void> {
  await db.session.deleteMany({ where: { userId } });
}
