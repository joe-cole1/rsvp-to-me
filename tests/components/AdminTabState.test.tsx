// Each admin tab owns its state, yet filters, unsaved drafts and lists must survive opening
// another tab, and a reopened list must be refetched (useAdminPagedList, KeepAliveTab).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "./render";
import AdminClient from "@/app/(app)/admin/AdminClient";
import { AdminMobileDrawer } from "@/app/(app)/admin/tabs/AdminMobileDrawer";
import { AdminSidebar } from "@/app/(app)/admin/tabs/AdminSidebar";

const m = vi.hoisted(() => ({
  users: vi.fn(),
  events: vi.fn(),
  role: vi.fn(),
  removeEvent: vi.fn(),
  updatePreset: vi.fn(),
  createPreset: vi.fn(),
  saveDefault: vi.fn(),
  replace: vi.fn(),
  previewDelivery: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock("@/app/actions/admin", () => ({
  getAdminUsers: m.users,
  getAdminEvents: m.events,
  updateUserRole: m.role,
  deleteEventAdmin: m.removeEvent,
  updateThemePreset: m.updatePreset,
  createThemePreset: m.createPreset,
  saveThemePresetDefault: m.saveDefault,
  getPresetIconSummaries: vi.fn().mockResolvedValue([]),
  getDeliveryDiagnosticsAction: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/app/actions/legacy-cleanup", () => ({ getLegacyNotificationStatusAction: vi.fn() }));
vi.mock("@/app/actions/gateways", () => ({
  previewDelivery: m.previewDelivery,
  configureGateway: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/app/actions/signin-settings", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: m.replace }),
  usePathname: () => "/admin",
  useSearchParams: () => m.params,
}));

const user = (name: string) => ({
  id: name,
  name,
  email: `${name}@example.test`,
  phone: null,
  role: "GUEST" as const,
  createdAt: new Date(),
  deletionRequestedAt: null,
  deletionScheduledAt: null,
  _count: { events: 0, rsvps: 0 },
});
const event = (title: string) => ({
  id: title,
  title,
  slug: title,
  startAt: new Date(),
  status: "PUBLISHED",
  visibility: "PUBLIC",
  hostName: "Host",
  hostEmail: "",
  rsvpCount: 0,
});
const preset = {
  id: "night",
  name: "Night",
  emoji: "🌙",
  base: "DARK" as const,
  gradientFrom: "#111111",
  gradientTo: "#222222",
  accentColor: "#333333",
  seasonal: false,
  month: null,
  cardOpacity: null,
  fontId: null,
  presentation: null,
  active: true,
  sortOrder: 0,
  createdAt: new Date(),
  originalSnapshot: null,
  defaultSnapshot: null,
};
const props = {
  initialStats: {
    totalUsers: 1,
    totalEvents: 1,
    totalRsvps: 0,
    totalCheckIns: 0,
    totalInviteCodes: 0,
  },
  initialUsers: { items: [user("First")], page: 1, hasMore: false },
  initialEvents: { items: [event("Picnic"), event("Gala")], page: 1, hasMore: false },
  initialInviteCodes: [],
  initialConfig: { email_provider: "console", email_from: "saved@example.test" },
  initialBackupConfig: {
    backup_schedule: "disabled",
    backup_keep_count: 7,
    last_backup_time: "",
  },
  initialBackups: [],
  initialThemePresets: [preset],
  sessionUser: null,
};
const open = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  m.params = new URLSearchParams();
  m.users.mockResolvedValue(props.initialUsers);
  m.events.mockResolvedValue(props.initialEvents);
});

describe("admin lists", () => {
  it("shows the server-rendered page at once and refetches whenever its tab opens", async () => {
    render(<AdminClient {...props} />);
    open("User management");
    expect(screen.getByText("First")).toBeVisible();
    await waitFor(() =>
      expect(m.users).toHaveBeenCalledExactlyOnceWith("", 1, { role: "ALL", status: "ACTIVE" })
    );
    expect(m.events).not.toHaveBeenCalled();
    open("Event moderation");
    expect(screen.getByText("First")).not.toBeVisible();
    m.users.mockResolvedValue({ items: [user("Newcomer")], page: 1, hasMore: false });
    open("User management");
    expect(await screen.findByText("Newcomer")).toBeVisible();
    expect(screen.queryByText("First")).not.toBeInTheDocument();
    expect(m.users).toHaveBeenCalledTimes(2);
  });

  it("keeps a search while another tab is open and repeats it on return", async () => {
    m.users.mockResolvedValue({ items: [user("Found")], page: 1, hasMore: false });
    const { rerender } = render(<AdminClient {...props} />);
    open("User management");
    fireEvent.change(screen.getByRole("textbox", { name: /Search users/ }), {
      target: { value: "fou" },
    });
    expect(await screen.findByText("Found")).toBeVisible();
    // A later server render carries the unfiltered page; it must not replace the results.
    rerender(
      <AdminClient
        {...props}
        initialUsers={{ items: [user("Unrelated")], page: 1, hasMore: false }}
      />
    );
    expect(screen.queryByText("Unrelated")).not.toBeInTheDocument();
    open("Overview");
    open("User management");
    expect(screen.getByRole("textbox", { name: /Search users/ })).toHaveValue("fou");
    await waitFor(() => expect(m.users).toHaveBeenCalledTimes(3));
    expect(m.users).toHaveBeenLastCalledWith("fou", 1, { role: "ALL", status: "ACTIVE" });
  });

  it("refetches after a mutation and reports it", async () => {
    m.role.mockResolvedValue({ success: true });
    render(<AdminClient {...props} />);
    open("User management");
    await waitFor(() => expect(m.users).toHaveBeenCalledOnce());
    m.users.mockResolvedValue({
      items: [{ ...user("First"), role: "HOST" }],
      page: 1,
      hasMore: false,
    });
    const row = screen.getByText("First").closest("tr")!;
    fireEvent.change(within(row).getByRole("combobox", { name: "Role" }), {
      target: { value: "HOST" },
    });
    expect(await screen.findByText("User role updated successfully!")).toBeVisible();
    await waitFor(() => expect(m.users).toHaveBeenCalledTimes(2));
    expect(within(row).getByRole("combobox", { name: "Role" })).toHaveValue("HOST");
  });

  it("steps back when a deletion empties the last page", async () => {
    m.removeEvent.mockResolvedValue({ success: true });
    m.events.mockImplementation(async (_query: string, page: number) =>
      page === 2
        ? { items: m.removeEvent.mock.calls.length ? [] : [event("Last")], page, hasMore: false }
        : { items: [event("Picnic")], page, hasMore: !m.removeEvent.mock.calls.length }
    );
    render(<AdminClient {...props} initialEvents={{ ...props.initialEvents, hasMore: true }} />);
    open("Event moderation");
    await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toBeEnabled());
    open("Next");
    expect(await screen.findByText("Last")).toBeVisible();
    open("Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Delete event" }));
    expect(await screen.findByText("Picnic")).toBeVisible();
    expect(m.removeEvent).toHaveBeenCalledWith("Last");
    expect(m.events).toHaveBeenLastCalledWith("", 1);
  });
});

describe("admin drafts", () => {
  it.each([
    ["Host settings", "Invite Code String", "party-2027"],
    ["Database backups", "BACKUPS TO RETAIN (ROTATION LIMIT)", "12"],
  ])("keeps an unsaved %s field while another tab is open", (tab, label, value) => {
    render(<AdminClient {...props} />);
    open(tab);
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    open("Overview");
    open(tab);
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(value);
  });

  it("keeps an unsaved email form while another tab is open", async () => {
    render(<AdminClient {...props} />);
    const openForm = () => {
      open("Notifications");
      fireEvent.click(screen.getByRole("button", { name: /Email Setup/ }));
    };
    openForm();
    expect(screen.getByLabelText("From Address")).toHaveValue("saved@example.test");
    fireEvent.change(screen.getByLabelText("From Address"), {
      target: { value: "draft@example.test" },
    });
    open("Overview");
    openForm();
    expect(screen.getByLabelText("From Address")).toHaveValue("draft@example.test");
    await act(async () => {}); // Let the tab's diagnostics request settle.
  });
});

it("holds the email delivery buttons while the SMS switch is being saved", async () => {
  let finish!: (preview: { blocked: number; revision: string }) => void;
  m.previewDelivery.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  render(<AdminClient {...props} />);
  open("Notifications");
  fireEvent.click(screen.getByRole("button", { name: /Email Setup/ }));
  const save = screen.getByRole("button", { name: "Save Settings" });
  expect(save).toBeEnabled();
  fireEvent.click(screen.getByRole("switch", { name: /SMS Notifications/ }));
  expect(save).toBeDisabled();
  await act(async () => finish({ blocked: 0, revision: "r1" }));
  await waitFor(() => expect(save).toBeEnabled());
});

describe("theme preset payloads", () => {
  const fields = {
    name: "Midnight",
    emoji: "🌙",
    base: "DARK",
    gradientFrom: "#111111",
    gradientTo: "#222222",
    accentColor: "#333333",
    seasonal: false,
    month: null,
    cardOpacity: null,
    fontId: null,
    presentation: { category: "general", tileIconId: "noto:artist-palette", effect: null },
  };

  it("sends exactly the editable fields and saves the same ones as the default", async () => {
    m.updatePreset.mockResolvedValue({ success: true });
    render(<AdminClient {...props} />);
    open("Theme presets");
    open("Edit");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: /Reset/ })).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("NAME"), { target: { value: "Midnight" } });
    expect(within(dialog).getByRole("button", { name: /Reset/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save as Default" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(m.updatePreset).toHaveBeenCalledExactlyOnceWith("night", fields);
    expect(m.saveDefault).toHaveBeenCalledWith("night");
    expect(screen.getByText("Midnight")).toBeVisible();
  });
});

describe("admin navigation", () => {
  it("lists the same tabs in the sidebar and the drawer", () => {
    const nav = { activeTab: "users" as const, handleTabChange: vi.fn(), setFeedback: vi.fn() };
    const sidebar = render(<AdminSidebar {...nav} />);
    const names = screen.getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual([
      "Overview",
      "User management",
      "Event moderation",
      "Defaults",
      "Host settings",
      "Sign-in methods",
      "Notifications",
      "Theme presets",
      "Database backups",
      "Documentation",
    ]);
    sidebar.unmount();
    const close = vi.fn();
    render(<AdminMobileDrawer {...nav} isDrawerOpen setIsDrawerOpen={close} />);
    const drawer = screen.getAllByRole("button").filter((b) => b.textContent);
    expect(drawer.map((button) => button.textContent)).toEqual(names);
    fireEvent.click(screen.getByRole("button", { name: "Documentation" }));
    expect(nav.handleTabChange).toHaveBeenCalledExactlyOnceWith("docs");
    expect(nav.setFeedback).toHaveBeenCalledWith(null);
    expect(close).toHaveBeenCalledWith(false);
  });

  it("asks the server for the guides when their tab opens and shows them on arrival", () => {
    const { rerender } = render(<AdminClient {...props} />);
    open("Documentation");
    expect(m.replace).toHaveBeenCalledWith("/admin?tab=docs", { scroll: false });
    expect(screen.getByText("Loading…")).toHaveAttribute("role", "status");
    rerender(<AdminClient {...props} documentation={<article>Installation guide</article>} />);
    expect(screen.getByRole("article")).toHaveTextContent("Installation guide");
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    // Another tab's render carries no guides; returning shows the last ones meanwhile.
    rerender(<AdminClient {...props} documentation={null} />);
    open("Overview");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    open("Documentation");
    expect(screen.getByRole("article")).toHaveTextContent("Installation guide");
  });

  it("opens the tab named in the URL, and the retired ones as Notifications", async () => {
    m.params = new URLSearchParams("tab=docs");
    const deepLink = render(
      <AdminClient {...props} documentation={<article>Installation guide</article>} />
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Documentation");
    expect(screen.getByRole("article")).toBeVisible();
    deepLink.unmount();
    m.params = new URLSearchParams("tab=email");
    render(<AdminClient {...props} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Notifications");
    await act(async () => {}); // Let the tab's diagnostics request settle.
  });
});
