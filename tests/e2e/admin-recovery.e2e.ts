import { test, expect } from "@playwright/test";

test("administrator recovery accepts same-origin form navigation and hides account details", async ({
  page,
}) => {
  await page.goto("/auth/sign-in");
  await page.getByRole("link", { name: "Administrator recovery" }).click();
  const code = page.getByLabel("Server code");
  await expect(code).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await code.fill("invalid");
  await code.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "Code invalid or expired" })
  ).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(0);
});
