import { db } from "./db";

/**
 * Open a transaction, run `sql` in it (typically a lock), and keep it open until
 * `release()`. Lets a test pause a competing writer at a known point (#982).
 */
export async function holdTransaction(sql: string, params: unknown[] = []) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let acquired!: () => void;
  const ready = new Promise<void>((resolve) => (acquired = resolve));
  const done = db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(sql, ...params);
      acquired();
      await released;
    },
    { maxWait: 10000, timeout: 20000 }
  );
  await Promise.race([ready, done]);
  return {
    async release() {
      release();
      await done;
    },
  };
}

/**
 * Wait until `count` other sessions in this database are blocked on a lock, so
 * the competing write is known to be waiting before the test lets it go.
 */
export async function waitForLockWaiters(count = 1, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [{ waiting }] = await db.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (waiting >= count) return;
    if (Date.now() > deadline) throw new Error(`No session waited on a lock within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
