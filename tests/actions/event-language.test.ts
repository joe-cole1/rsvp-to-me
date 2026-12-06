// #962: hosts and co-hosts choose an event's language through the allow-listed
// settings save; only supported languages (or null for the site default) pass.
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGetSession, mockEventFindUnique, mockEventUpdate } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockEventFindUnique: vi.fn(),
  mockEventUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    event: { findUnique: mockEventFindUnique, update: mockEventUpdate },
    // #982: settings save in one transaction.
    async $transaction(action: (tx: unknown) => Promise<unknown>) {
      return action(this);
    },
  },
}));
vi.mock("@/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => true, getClientIp: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
}));

import { saveEventSettings } from "@/app/actions/event";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue({ userId: "host1", role: "HOST" });
  mockEventFindUnique.mockResolvedValue({ hostId: "host1", slug: "my-party", coHosts: [] });
  mockEventUpdate.mockResolvedValue({});
});

describe("#962 event language setting", () => {
  it.each(["de-DE", null])("saves %s", async (uiLocale) => {
    expect(await saveEventSettings("evt1", { uiLocale })).toEqual({ success: true });
    expect(mockEventUpdate.mock.calls[0][0].data.uiLocale).toBe(uiLocale);
  });

  it("lets a co-host change it", async () => {
    mockGetSession.mockResolvedValue({ userId: "cohost1", role: "HOST" });
    mockEventFindUnique.mockResolvedValue({
      hostId: "host1",
      slug: "my-party",
      coHosts: [{ userId: "cohost1" }],
    });
    expect(await saveEventSettings("evt1", { uiLocale: "nl-NL" })).toEqual({ success: true });
    expect(mockEventUpdate.mock.calls[0][0].data.uiLocale).toBe("nl-NL");
  });

  it.each(["fr-FR", "constructor", "", "DE-de"])(
    "rejects unsupported value %j without saving",
    async (uiLocale) => {
      await expect(saveEventSettings("evt1", { uiLocale })).rejects.toThrow();
      expect(mockEventUpdate).not.toHaveBeenCalled();
    }
  );

  it("refuses someone who doesn't host the event", async () => {
    mockGetSession.mockResolvedValue({ userId: "stranger", role: "HOST" });
    await expect(saveEventSettings("evt1", { uiLocale: "de-DE" })).rejects.toThrow();
    expect(mockEventUpdate).not.toHaveBeenCalled();
  });

  it("leaves the language unchanged when a save doesn't mention it", async () => {
    await saveEventSettings("evt1", { commentsEnabled: true });
    expect(mockEventUpdate.mock.calls[0][0].data).not.toHaveProperty("uiLocale");
  });
});
