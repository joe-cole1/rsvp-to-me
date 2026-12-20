import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import { seedLoginProof } from "./login-proof";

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

test("an administrator saves recovery codes and uses one to open recovery", async ({
  page,
  context,
}) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = randomUUID();
  try {
    await pool.query(
      `INSERT INTO "User" (id,email,name,role,"createdAt") VALUES ($1,$2,'Recovery owner','ADMIN',now())`,
      [userId, userId + "@test.internal"]
    );
    const token = await seedLoginProof(pool, userId);
    await page.goto("/auth/verify?token=" + token + "&redirect=/profile");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const section = page.getByRole("region", { name: "Recovery codes" });
    await section.getByRole("button", { name: "Create recovery codes" }).click();
    const items = section.getByRole("list", { name: "Your new recovery codes" }).locator("code");
    await expect(items).toHaveCount(5);
    const code = await items.first().innerText();
    const confirm = section.getByRole("button", { name: "Use these codes" });
    await expect(confirm).toBeDisabled();
    await section.getByRole("checkbox", { name: "I saved these codes" }).check();
    await confirm.click();
    await expect(section.getByText("Your new recovery codes are ready.")).toBeVisible();
    await page.reload();
    await expect(section.getByText(/^5 of 5 codes left/)).toBeVisible();
    await expect(page.getByText(code)).toHaveCount(0);

    await context.clearCookies();
    await page.goto("/auth/recover");
    const pageBg = await page.evaluate(() => {
      const card = document.querySelector("section");
      const wrapper = card?.parentElement;
      return wrapper ? getComputedStyle(wrapper).backgroundImage : "";
    });
    expect(pageBg).toContain("linear-gradient");
    await page.getByLabel("Recovery code or server code").fill(code.toLowerCase());
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("combobox", { name: "Administrator" })).toBeVisible();
    expect(page.url()).not.toContain(code);

    // Choosing SMTP shows optional username/password fields and preserves ?provider=smtp on POST failure.
    await page.getByRole("link", { name: "SMTP", exact: true }).click();
    await expect(page).toHaveURL(/\/auth\/recover\?provider=smtp/);
    await expect(page.getByLabel("Username (optional)")).toBeVisible();
    await expect(page.getByLabel("Password (optional)")).toBeVisible();
    await page.getByRole("combobox", { name: "Administrator" }).selectOption(userId);
    await page.getByLabel("From address").fill("sender@example.test");
    await page.getByLabel("SMTP host").fill("smtp.example.test");
    await page.getByLabel("Port").fill("587");
    await page.getByLabel("Username (optional)").fill("only-user");
    await page.getByRole("button", { name: "Send confirmation code" }).click();
    await expect(page).toHaveURL(/\/auth\/recover\?status=failed&provider=smtp/);
    await expect(
      page.getByRole("alert").filter({ hasText: "Could not send a code" })
    ).toBeVisible();
    await expect(page.getByLabel("Username (optional)")).toBeVisible();

    // Recovery is not a sign-in.
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/auth\/sign-in/);

    await context.clearCookies();
    await page.goto("/auth/recover");
    await page.getByLabel("Recovery code or server code").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Code invalid or expired" })
    ).toBeVisible();
  } finally {
    await pool.query('DELETE FROM "User" WHERE id=$1', [userId]);
    await pool.end();
  }
});
