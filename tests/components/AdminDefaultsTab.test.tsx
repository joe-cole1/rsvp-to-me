import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "./render";
import { DefaultsTab } from "@/app/(app)/admin/tabs/DefaultsTab";
import { AdminSidebar } from "@/app/(app)/admin/tabs/AdminSidebar";
const m = vi.hoisted(() => ({ update: vi.fn(), saved: vi.fn() }));
vi.mock("@/app/actions/admin", () => ({ updateSystemConfig: m.update }));
beforeEach(() => {
  vi.clearAllMocks();
  m.update.mockResolvedValue({ success: true });
});
describe("Admin → Defaults (#962)", () => {
  it("lists Defaults in the admin navigation", () => {
    const change = vi.fn();
    render(<AdminSidebar activeTab="overview" handleTabChange={change} setFeedback={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Defaults" }));
    expect(change).toHaveBeenCalledWith("defaults");
  });
  it("shows the current default language with a label and hint", () => {
    render(<DefaultsTab defaultLocale="nl-NL" onSaved={m.saved} />);
    const select = screen.getByLabelText("Default language");
    expect(select).toHaveValue("nl-NL");
    expect(select).toHaveAccessibleDescription(/People who chose a language keep it/);
  });
  it("treats a missing or unsupported value as English", () => {
    render(<DefaultsTab defaultLocale="retired" onSaved={m.saved} />);
    expect(screen.getByLabelText("Default language")).toHaveValue("en-US");
  });
  it("saves as soon as the language changes and confirms it", async () => {
    render(<DefaultsTab defaultLocale="en-US" onSaved={m.saved} />);
    fireEvent.change(screen.getByLabelText("Default language"), { target: { value: "es-ES" } });
    expect(await screen.findByText("The default language is now Español.")).toHaveAttribute(
      "role",
      "status"
    );
    expect(m.update).toHaveBeenCalledWith("default_locale", "es-ES");
    expect(m.saved).toHaveBeenCalledWith("es-ES");
    expect(screen.getByLabelText("Default language")).toHaveValue("es-ES");
  });
  it("restores the confirmed language and says so when saving fails", async () => {
    m.update.mockRejectedValueOnce(new Error("network"));
    render(<DefaultsTab defaultLocale="de-DE" onSaved={m.saved} />);
    fireEvent.change(screen.getByLabelText("Default language"), { target: { value: "nl-NL" } });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't save the default language. It is still Deutsch."
    );
    expect(screen.getByLabelText("Default language")).toHaveValue("de-DE");
    expect(m.saved).not.toHaveBeenCalled();
  });
});
