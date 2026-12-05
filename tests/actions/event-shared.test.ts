import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/auth-guards", () => ({ assertHost: vi.fn(), assertHostOrCohost: vi.fn() }));

import { isHostOrCohost } from "@/app/actions/event/shared";
import type { SessionData } from "@/lib/session";

const event = { hostId: "host-1", coHosts: [{ userId: "cohost-1" }] };
const session = (userId: string, role: SessionData["role"] = "HOST"): SessionData => ({
  userId,
  role,
  email: `${userId}@example.com`,
});

describe("isHostOrCohost", () => {
  it("accepts the owner, a co-host and an administrator", () => {
    expect(isHostOrCohost(session("host-1"), event)).toBe(true);
    expect(isHostOrCohost(session("cohost-1"), event)).toBe(true);
    expect(isHostOrCohost(session("admin-1", "ADMIN"), event)).toBe(true);
  });

  it("rejects other signed-in users and anonymous guests", () => {
    expect(isHostOrCohost(session("guest-1"), event)).toBe(false);
    expect(isHostOrCohost(null, event)).toBe(false);
    expect(isHostOrCohost(null, { hostId: "host-1", coHosts: [] })).toBe(false);
  });
});
