// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "./render";
import { OverviewTab } from "@/app/(app)/admin/tabs/OverviewTab";
import english from "@/messages/en-US.json";
import german from "@/messages/de-DE.json";

const stats = {
  totalUsers: 1,
  totalEvents: 0,
  totalRsvps: 0,
  totalCheckIns: 0,
  totalInviteCodes: 0,
};

describe("ADMIN_RECOVERY reminder", () => {
  it("asks administrators to remove the setting while it is on", () => {
    render(<OverviewTab initialStats={stats} recoveryArmed />);
    const notice = screen.getByText(english.Ui.Admin.RecoveryNotice.title).closest("[role]");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveTextContent(english.Ui.Admin.RecoveryNotice.body);
  });

  it("follows the interface language", () => {
    render(<OverviewTab initialStats={stats} recoveryArmed />, {
      locale: "de-DE",
      messages: german,
    });
    expect(screen.getByText(german.Ui.Admin.RecoveryNotice.title)).toBeInTheDocument();
  });

  it("stays hidden while the setting is off", () => {
    render(<OverviewTab initialStats={stats} />);
    expect(screen.queryByText(english.Ui.Admin.RecoveryNotice.title)).toBeNull();
  });
});
