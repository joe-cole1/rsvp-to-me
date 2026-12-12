// Root cause: replacing an account contact left old notification proofs active.
import { it, vi, expect } from "vitest";
import type { Prisma } from "@/app/generated/prisma/client";
import { retireChangedAccountConnection } from "@/lib/notifications/lifecycle";
it.each(["email", "sms"])(
  "retires only the former %s account connection and bindings",
  async (channel) => {
    const write = vi.fn(),
      lookup = vi.fn(async () => ({ id: "connection" }));
    const tx = {
      $executeRaw: vi.fn(),
      notificationConnection: { findFirst: lookup, update: write },
      notificationBinding: { updateMany: write },
      notificationChallenge: { updateMany: write },
    };
    await retireChangedAccountConnection(
      "user",
      channel,
      "former",
      tx as unknown as Prisma.TransactionClient
    );
    expect(lookup).toHaveBeenCalledWith({
      where: { userId: "user", channel, destination: "former", revokedAt: null },
    });
    expect(write).toHaveBeenCalledWith({
      where: { id: "connection" },
      data: { revokedAt: expect.any(Date), status: "REVOKED", generation: { increment: 1 } },
    });
    expect(write).toHaveBeenCalledWith({
      where: { connectionId: "connection" },
      data: { revokedAt: expect.any(Date) },
    });
    expect(write).toHaveBeenCalledTimes(3);
  }
);
