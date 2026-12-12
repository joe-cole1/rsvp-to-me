import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreate, mockQueryRaw, mockExecuteRaw, rows } = vi.hoisted(() => {
  const rows: Record<string, unknown>[] = [];
  const mockExecuteRaw = vi.fn().mockResolvedValue(1);
  const mockCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    rows.push(data);
    return data;
  });
  const mockQueryRaw = vi.fn();
  return { mockCreate, mockQueryRaw, mockExecuteRaw, rows };
});

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: async <T>(
      fn: (tx: {
        $executeRaw: typeof mockExecuteRaw;
        deliveryDiagnostic: { create: typeof mockCreate };
      }) => Promise<T>
    ) => fn({ $executeRaw: mockExecuteRaw, deliveryDiagnostic: { create: mockCreate } }),
    $queryRaw: mockQueryRaw,
  },
}));

import {
  deliveryChannelSchema,
  deliveryProviderSchema,
  recentDeliveryDiagnostics,
  recentEmailDiagnostics,
  startDeliveryDiagnostic,
} from "@/lib/delivery-diagnostics";

beforeEach(() => {
  vi.clearAllMocks();
  rows.length = 0;
});

describe("lib/delivery-diagnostics", () => {
  it("widens channel and provider allowlists to include telegram and apprise", () => {
    expect(deliveryChannelSchema.options).toEqual([
      "email",
      "telegram",
      "signal",
      "whatsapp",
      "sms",
      "apprise",
    ]);
    expect(deliveryProviderSchema.options).toEqual([
      "smtp",
      "cloudflare",
      "cloudflare_api",
      "apprise",
      "twilio",
    ]);
    expect(deliveryChannelSchema.safeParse("unknown").success).toBe(false);
    expect(deliveryProviderSchema.safeParse("arbitrary").success).toBe(false);
  });

  it("records telegram/apprise diagnostics fire-and-forget and projects UTC timestamps", async () => {
    const finish = startDeliveryDiagnostic("telegram", "event", "apprise");
    finish([{ status: "accepted" }]);

    await vi.waitFor(() => expect(mockCreate).toHaveBeenCalledOnce());
    expect(rows[0]).toMatchObject({
      channel: "telegram",
      provider: "apprise",
      category: "event",
      outcome: "accepted",
      reason: null,
    });

    const recordedAt = new Date("2026-12-08T10:15:00.000Z");
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "11111111-1111-4111-8111-111111111111",
        at: recordedAt,
        elapsedMs: 42,
        channel: "telegram",
        provider: "apprise",
        category: "admin_test",
        outcome: "accepted",
        reason: null,
      },
    ]);

    const history = await recentDeliveryDiagnostics("telegram");
    expect(history).toEqual({
      available: true,
      entries: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          at: recordedAt.getTime(),
          elapsedMs: 42,
          channel: "telegram",
          provider: "apprise",
          category: "admin_test",
          outcome: "accepted",
        },
      ],
    });
    const sqlStrings = (mockQueryRaw.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(sqlStrings).toContain("AT TIME ZONE 'UTC'");
  });

  it("preserves recentEmailDiagnostics compatibility by stripping channel", async () => {
    const at = new Date("2026-12-08T10:15:00.000Z");
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "22222222-2222-4222-8222-222222222222",
        at,
        elapsedMs: 12,
        channel: "email",
        provider: "smtp",
        category: "account",
        outcome: "accepted",
        reason: null,
      },
    ]);
    const emailHistory = await recentEmailDiagnostics();
    expect(emailHistory).toEqual({
      available: true,
      entries: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          at: at.getTime(),
          elapsedMs: 12,
          provider: "smtp",
          category: "account",
          outcome: "accepted",
        },
      ],
    });
  });
});
