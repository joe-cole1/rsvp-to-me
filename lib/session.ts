import { sealData, unsealData } from "iron-session";
import { cookies } from "next/headers";
import { cache } from "react";
import { db } from "@/lib/db";
import { logSafe } from "./logger";

export interface SessionData {
  userId: string;
  email: string;
  role: "HOST" | "ADMIN" | "GUEST";
  sessionId?: string;
}

export const COOKIE_NAME = "rsvp-session";
export const SESSION_TTL = 60 * 60 * 24 * 7; // 7 days
const TTL = SESSION_TTL;

function getPassword(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must be at least 32 characters");
  }
  return secret;
}

/**
 * The signed-in session, checked against the database. `cache()` shares one check
 * between the components of a single render. Server Actions and Route Handlers are
 * not part of a render, so there every call checks again and a session revoked by
 * the action is seen as revoked (tests/lib/session-cache.test.ts).
 */
export const getSession = cache(async (): Promise<SessionData | null> => {
  const cookieStore = await cookies();
  const sealed = cookieStore.get(COOKIE_NAME)?.value;
  if (!sealed) return null;

  try {
    const session = await unsealData<SessionData>(sealed, {
      password: getPassword(),
      ttl: TTL,
    });
    if (!session || !session.sessionId) return null;

    // PostgreSQL is the sole session, revocation, and role authority.
    const record = await db.session.findUnique({
      where: { id: session.sessionId },
      include: { user: { select: { role: true, email: true, phone: true, deletedAt: true } } },
    });
    if (
      !record ||
      record.userId !== session.userId ||
      record.expiresAt <= new Date() ||
      record.user.deletedAt != null
    ) {
      return null;
    }
    session.role = record.user.role;
    session.email = record.user.email ?? record.user.phone ?? session.email;

    return session;
  } catch {
    return null;
  }
});

export async function sealSession(data: SessionData): Promise<string> {
  return sealData(data, { password: getPassword(), ttl: TTL });
}

export async function writeSessionCookie(data: SessionData) {
  const sealed = await sealSession(data);

  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, sealed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" && process.env.DISABLE_HSTS !== "true",
    sameSite: "lax",
    maxAge: TTL,
    path: "/",
  });
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const sealed = cookieStore.get(COOKIE_NAME)?.value;
  if (sealed) {
    try {
      const session = await unsealData<SessionData>(sealed, {
        password: getPassword(),
        ttl: TTL,
      });
      if (session?.sessionId) {
        await db.session
          .delete({ where: { id: session.sessionId } })
          .catch(logSafe("destroySession:db-delete"));
      }
    } catch {}
  }
  cookieStore.delete(COOKIE_NAME);
}
