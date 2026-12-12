// #986: backup action failures must never render transport or filesystem details.
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "./render";
import AdminClient from "@/app/(app)/admin/AdminClient";
const m = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn() }));
vi.mock("@/app/actions/admin", () => ({
  createBackupAction: m.create,
  deleteBackupAction: m.remove,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams("tab=backups"),
}));
const page = { page: 1, items: [], hasMore: false };
function openBackups() {
  render(
    <AdminClient
      initialStats={{
        totalUsers: 1,
        totalEvents: 0,
        totalRsvps: 0,
        totalCheckIns: 0,
        totalInviteCodes: 0,
      }}
      initialUsers={page}
      initialEvents={page}
      initialConfig={{}}
      initialInviteCodes={[]}
      initialDocs={[]}
      sessionUser={null}
      initialThemePresets={[]}
      initialBackupConfig={{
        backup_schedule: "disabled",
        backup_keep_count: 7,
        last_backup_time: "",
      }}
      initialBackups={[{ filename: "backup_sample.sql", sizeBytes: 1, createdAt: new Date() }]}
    />
  );
}
it.each(["returned", "thrown"])("reports a %s creation failure safely", async (mode) => {
  if (mode === "returned") m.create.mockResolvedValueOnce({ success: false });
  else m.create.mockRejectedValueOnce(new Error("private-command"));
  openBackups();
  fireEvent.click(await screen.findByRole("button", { name: "Create Backup Now" }));
  expect(await screen.findByText("Failed to create backup.")).toBeInTheDocument();
  expect(screen.queryByText(/private-command/)).not.toBeInTheDocument();
});
it("keeps a failed deletion visible without exposing its error", async () => {
  m.remove.mockRejectedValueOnce(new Error("private-path"));
  openBackups();
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const buttons = await screen.findAllByRole("button", { name: "Delete" });
  fireEvent.click(buttons.at(-1)!);
  expect(await screen.findByText("Failed to delete backup.")).toBeInTheDocument();
  expect(screen.queryByText(/private-path/)).not.toBeInTheDocument();
  expect(screen.getByText("backup_sample.sql")).toBeInTheDocument();
});
