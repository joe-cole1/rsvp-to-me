import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "./render";
import FinishForm from "@/app/auth/oidc/finish/FinishForm";
const m = vi.hoisted(() => ({ cancel: vi.fn(), finish: vi.fn() }));
vi.mock("@/app/actions/oidc", () => ({ cancelOidc: m.cancel, finishOidc: m.finish }));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({ runWithCaptcha: vi.fn() }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  m.cancel.mockResolvedValue({ error: true });
  m.finish.mockResolvedValue({ error: true });
});
const props = { provider: "Example", receipt: "pending", initialName: "", open: false };
it("offers account switching instead of linking a mismatched account and cancels the displayed request", async () => {
  render(<FinishForm {...props} action="wrong" />);
  expect(screen.queryByRole("button", { name: "Connect account" })).toBeNull();
  expect(screen.getByRole("link", { name: /existing account/ }).getAttribute("href")).toBe(
    "/auth/sign-in?redirect=%2Fauth%2Foidc%2Ffinish"
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await screen.findByText(/couldn’t cancel/)).toBeTruthy();
  expect(m.cancel).toHaveBeenCalledWith("pending");
  expect(m.finish).not.toHaveBeenCalled();
});
it("asks for explicit replacement and passes the displayed consent receipt", async () => {
  render(<FinishForm {...props} action="link" replaceMethodId="prior" />);
  expect(m.finish).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Replace connection" }));
  expect(await screen.findByText(/couldn’t connect/)).toBeTruthy();
  expect(m.finish).toHaveBeenCalledWith("pending", undefined, undefined, "prior");
});
