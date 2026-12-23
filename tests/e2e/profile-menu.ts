import { expect, type Page } from "@playwright/test";
import { waitForReactHandlers } from "./csp-helpers";

/**
 * Open the profile menu once the page can respond. The button is in the server's HTML,
 * so it is visible before the scripts load, and a click that early is lost.
 */
export async function openProfileMenu(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Open profile menu" });
  await expect(button).toBeVisible();
  await waitForReactHandlers(button, ["onClick"], 30_000);
  await button.click();
  await expect(page.getByRole("menu", { name: "Profile menu" })).toBeVisible();
}
