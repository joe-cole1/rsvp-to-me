/**
 * Whether a write failed because a row it references no longer exists (Prisma
 * P2003). Poll votes and potluck claims hit this when their RSVP is deleted while
 * the request is in flight (#982).
 */
export function isForeignKeyViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2003";
}
