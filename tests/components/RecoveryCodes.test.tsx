// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "./render";
import { RecoveryCodes } from "@/components/auth/RecoveryCodes";
import { OverviewTab } from "@/app/(app)/admin/tabs/OverviewTab";
import english from "@/messages/en-US.json";
import german from "@/messages/de-DE.json";

const m = vi.hoisted(() => ({ create: vi.fn(), confirm: vi.fn(), check: vi.fn() }));
vi.mock("@/app/actions/recovery-codes", () => ({
  createRecoveryCodes: m.create,
  confirmRecoveryCodes: m.confirm,
}));
vi.mock("@/components/auth/IdentityCheck", () => ({
  default: ({ onSuccess }: { onSuccess: () => void }) => (
    <button type="button" onClick={onSuccess}>
      identity
    </button>
  ),
}));

const t = english.Ui.RecoveryCodes;
const codes = ["AAAA-1111", "BBBB-2222"];
const none = { remaining: 0, total: 5, createdAt: null };
const some = { remaining: 3, total: 5, createdAt: new Date("2026-12-01T12:00:00Z") };
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  m.create.mockResolvedValue({ state: "codes", setId: "set", codes });
  m.confirm.mockResolvedValue({ state: "done" });
});

describe("recovery codes in Profile", () => {
  it("turns a set on only after the administrator says it is saved, then hides it", async () => {
    render(<RecoveryCodes status={none} />);
    expect(screen.getByText(t.none)).toBeInTheDocument();
    fireEvent.click(button(t.create));
    expect(await screen.findByText(codes[0])).toBeInTheDocument();
    expect(screen.getByText(t.protect)).toBeInTheDocument();
    expect(button(t.confirm)).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: t.saved }));
    fireEvent.click(button(t.confirm));
    expect(await screen.findByText(t.done)).toBeInTheDocument();
    expect(m.confirm).toHaveBeenCalledExactlyOnceWith("set");
    expect(screen.queryByText(codes[0])).toBeNull();
    expect(button(t.replace)).toBeEnabled();
  });

  it("scrolls into view when the link from Overview names it", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<RecoveryCodes status={none} />).unmount();
    expect(scroll).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "#recovery-codes");
    render(<RecoveryCodes status={none} />);
    expect(scroll).toHaveBeenCalledOnce();
    window.history.replaceState(null, "", "/");
  });

  it("asks for an identity check first when the sign-in is not recent", async () => {
    m.create.mockResolvedValueOnce({ state: "identity" });
    render(<RecoveryCodes status={none} />);
    fireEvent.click(button(t.create));
    fireEvent.click(await screen.findByRole("button", { name: "identity" }));
    expect(await screen.findByText(codes[1])).toBeInTheDocument();
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("says the current codes still work, and cancelling changes nothing", async () => {
    render(<RecoveryCodes status={some} />);
    fireEvent.click(button(t.replace));
    expect(await screen.findByText(t.keep)).toBeInTheDocument();
    fireEvent.click(button(english.Ui.Common.cancel));
    expect(screen.queryByText(codes[0])).toBeNull();
    expect(screen.getByText(/^3 of 5 codes left/)).toBeInTheDocument();
    expect(m.confirm).not.toHaveBeenCalled();
  });

  it("copies the codes, and says so when the browser refuses", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("no"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<RecoveryCodes status={none} />);
    fireEvent.click(button(t.create));
    await screen.findByText(codes[0]);
    fireEvent.click(button(t.copy));
    expect(await screen.findByText(t.copied)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(codes.join("\n"));
    fireEvent.click(button(t.copy));
    expect(await screen.findByRole("alert")).toHaveTextContent(t.copyFailed);
    vi.unstubAllGlobals();
  });

  it("reports failures without showing codes that don't work", async () => {
    m.create.mockRejectedValueOnce(Error("offline"));
    render(<RecoveryCodes status={none} />);
    fireEvent.click(button(t.create));
    expect(await screen.findByRole("alert")).toHaveTextContent(t.failed);
    m.confirm.mockResolvedValue({ state: "invalid" });
    fireEvent.click(button(t.create));
    fireEvent.click(await screen.findByRole("checkbox", { name: t.saved }));
    fireEvent.click(button(t.confirm));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(t.confirmFailed));
    expect(screen.queryByText(codes[0])).toBeNull();
  });
});

describe("recovery codes in Overview", () => {
  const stats = {
    totalUsers: 1,
    totalEvents: 0,
    totalRsvps: 0,
    totalCheckIns: 0,
    totalInviteCodes: 0,
  };
  const status = { ...some, admins: 2, covered: 1, lastUsedAt: null };
  const admin = english.Ui.Admin.RecoveryCodes;

  it("shows what is left and links to Profile", () => {
    render(<OverviewTab initialStats={stats} recoveryCodes={status} />);
    expect(screen.getByText("You have 3 of 5 recovery codes left.")).toBeInTheDocument();
    expect(screen.getByText("Administrators with recovery codes: 1 of 2.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: admin.manage })).toHaveAttribute(
      "href",
      "/profile#recovery-codes"
    );
    expect(screen.queryByText(admin.usedTitle)).toBeNull();
  });

  it("warns every administrator after a code was used", () => {
    render(
      <OverviewTab initialStats={stats} recoveryCodes={{ ...status, lastUsedAt: new Date() }} />
    );
    expect(screen.getByText(admin.usedTitle)).toBeInTheDocument();
  });

  it("follows the interface language", () => {
    render(<OverviewTab initialStats={stats} recoveryCodes={{ ...status, remaining: 0 }} />, {
      locale: "de-DE",
      messages: german,
    });
    expect(screen.getByText(german.Ui.Admin.RecoveryCodes.none)).toBeInTheDocument();
  });
});
