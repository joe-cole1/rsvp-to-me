// @vitest-environment jsdom
// Root cause: two failures of saved recovery codes (#1050) were handled as if
// nothing had happened on the server. A lost confirmation response was reported
// as "these codes don't work" although the set could already be active, and the
// storage check before spending a code only looked at the folder, so a full or
// read-only temporary directory spent the code without opening recovery.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "../components/render";
import { RecoveryCodes } from "@/components/auth/RecoveryCodes";
import { advance, type SavedCodes } from "@/lib/recovery/flow";
import { prepareStorage } from "@/lib/recovery/grant";
import english from "@/messages/en-US.json";

const m = vi.hoisted(() => ({ create: vi.fn(), confirm: vi.fn() }));
vi.mock("@/app/actions/recovery-codes", () => ({
  createRecoveryCodes: m.create,
  confirmRecoveryCodes: m.confirm,
}));
vi.mock("@/components/auth/IdentityCheck", () => ({ default: () => null }));

describe("a confirmation without a clear answer", () => {
  const t = english.Ui.RecoveryCodes;
  const code = "AAAA-1111";
  const button = (name: string) => screen.getByRole("button", { name });
  beforeEach(() => {
    vi.resetAllMocks();
    m.create.mockResolvedValue({ state: "codes", setId: "set", codes: [code] });
  });
  async function confirm() {
    render(<RecoveryCodes status={{ remaining: 2, total: 5, createdAt: new Date() }} />);
    fireEvent.click(button(t.replace));
    fireEvent.click(await screen.findByRole("checkbox", { name: t.saved }));
    fireEvent.click(button(t.confirm));
  }

  it.each([
    ["the response is lost", () => m.confirm.mockRejectedValueOnce(Error("offline"))],
    ["the server can't tell", () => m.confirm.mockResolvedValueOnce({ state: "error" })],
  ])("keeps the codes on screen when %s, and a retry settles it", async (_, fail) => {
    fail();
    m.confirm.mockResolvedValueOnce({ state: "done" });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain(t.unsure);
    expect(screen.getByText(code)).toBeTruthy();
    expect(screen.queryByText(t.confirmFailed)).toBeNull();
    // Both are untrue now: the old codes may have ended, and leaving may lose the new ones.
    expect(screen.queryByText(t.keep)).toBeNull();
    expect(screen.queryByRole("button", { name: english.Ui.Common.cancel })).toBeNull();

    fireEvent.click(button(t.confirm));
    expect(await screen.findByText(t.done)).toBeTruthy();
    expect(m.confirm.mock.calls).toEqual([["set"], ["set"]]);
    expect(screen.queryByText(code)).toBeNull();
  });

  it("says the codes don't work only when the server has ruled them out", async () => {
    m.confirm.mockResolvedValue({ state: "invalid" });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain(t.confirmFailed);
    expect(screen.queryByText(code)).toBeNull();
  });
});

describe("recovery storage", () => {
  let temp = "";
  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "rsvp-saved-storage-"));
    vi.stubEnv("TMPDIR", temp);
    vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const name of readdirSync(temp)) chmodSync(join(temp, name), 0o700);
    rmSync(temp, { recursive: true, force: true });
  });

  it("leaves nothing behind when it is writable", () => {
    prepareStorage();
    expect(readdirSync(join(temp, readdirSync(temp)[0]))).toEqual([]);
  });

  // Root ignores the permission that stands in for a full or read-only disk.
  it.skipIf(process.getuid?.() === 0)(
    "keeps a saved code unspent when its folder can't be written",
    async () => {
      prepareStorage();
      chmodSync(join(temp, readdirSync(temp)[0]), 0o500);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const redeem = vi.fn<SavedCodes["redeem"]>().mockResolvedValue("owner");
      const saved = {
        parse: (text: string) => text,
        allowed: async () => true,
        redeem,
        completed: async () => {},
      };
      const form = new URLSearchParams({ operator: "code" });
      await expect(advance(form, "", false, saved)).resolves.toEqual({
        status: "storage",
        token: "",
      });
      expect(redeem).not.toHaveBeenCalled();
      expect(warn.mock.calls.join()).toContain("admin.recovery.unavailable");
    }
  );
});
