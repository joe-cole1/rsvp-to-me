// @vitest-environment jsdom
// Root cause (task d2b41b29): app/e/[slug]/settings/page.tsx spread `...event` directly into
// SettingsPage client props, serializing the bcrypt `passwordHash` into the RSC payload solely
// to check `Boolean(event.passwordHash)`. Found during December 2026 audit.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/tests/components/render";

const m = vi.hoisted(() => ({
  findEvent: vi.fn(),
  settingsProps: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () => ({
    id: "owner-1",
    email: "owner@example.com",
    name: "Owner",
    avatarUrl: null,
    preferredLocale: null,
    role: "HOST",
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    event: { findUnique: m.findEvent },
  },
}));
vi.mock("@/lib/config", () => ({
  getChannelConfig: vi.fn().mockResolvedValue({ email: true, sms: false }),
}));
vi.mock("@/app/actions/event", () => ({
  getActiveThemePresets: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/editor-icon-summaries", () => ({
  getEditorIconSummaries: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/components/event/SettingsPage", () => ({
  SettingsPage: (props: Record<string, unknown>) => {
    m.settingsProps(props);
    return null;
  },
}));

import EventSettingsRoute from "@/app/e/[slug]/settings/page";

const baseEvent = {
  id: "event-1",
  slug: "picnic",
  hostId: "owner-1",
  coHosts: [],
  theme: null,
  rsvpFields: [],
  questionnaireSubmissions: [],
  rsvps: [],
  _count: { rsvps: 0, invitations: 0 },
};

const props = {
  params: Promise.resolve({ slug: "picnic" }),
} as never;

beforeEach(() => {
  m.findEvent.mockReset();
  m.settingsProps.mockReset();
});

describe("settings route strips passwordHash before client props (d2b41b29)", () => {
  it("never passes passwordHash to SettingsPage and passes hasPassword: true when set", async () => {
    m.findEvent.mockResolvedValue({ ...baseEvent, passwordHash: "$2b$10$secretHashValue" });
    render(await EventSettingsRoute(props));
    const passed = m.settingsProps.mock.calls.at(-1)?.[0] as { event: Record<string, unknown> };
    expect(passed.event).not.toHaveProperty("passwordHash");
    expect(passed.event.hasPassword).toBe(true);
  });

  it("passes hasPassword: false when passwordHash is null", async () => {
    m.findEvent.mockResolvedValue({ ...baseEvent, passwordHash: null });
    render(await EventSettingsRoute(props));
    const passed = m.settingsProps.mock.calls.at(-1)?.[0] as { event: Record<string, unknown> };
    expect(passed.event).not.toHaveProperty("passwordHash");
    expect(passed.event.hasPassword).toBe(false);
  });
});
