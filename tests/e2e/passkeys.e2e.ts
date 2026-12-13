import { randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";
import { Pool } from "pg";
import { seedLoginProof } from "./login-proof";

test.use({ viewport: { width: 390, height: 844 } });

async function fitsOnPhone(locator: Locator) {
  await expect(locator).toBeVisible({ timeout: 15000 });
  expect(
    await locator.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect();
      return (
        left >= 0 &&
        right <= document.documentElement.clientWidth &&
        el.scrollWidth <= el.clientWidth &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth
      );
    })
  ).toBe(true);
}

test("a host can dismiss the invitation, manage a passkey and sign in without an identifier on mobile", async ({
  page,
  context,
}) => {
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = randomUUID();
  try {
    await pool.query(
      `INSERT INTO "User" (id,email,name,role,"createdAt") VALUES ($1,$2,'Passkey owner','HOST',now())`,
      [userId, userId + "@test.internal"]
    );
    const token = await seedLoginProof(pool, userId);
    await page.goto("/auth/verify?token=" + token + "&redirect=/dashboard");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const offer = page.getByRole("heading", { name: "Sign in faster next time" });
    await fitsOnPhone(offer);
    await page.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(offer).toBeHidden();
    await page.goto("/profile");
    const settings = page.getByRole("region", { name: "Sign-in methods" });
    await fitsOnPhone(settings);
    await expect(offer).toBeHidden();
    const create = settings.getByRole("button", { name: "Create a passkey" });
    await create.click();
    await expect(settings.getByText("Passkey 1", { exact: true })).toBeVisible({ timeout: 15000 });
    const { credentials } = await client.send("WebAuthn.getCredentials", { authenticatorId });
    expect(credentials.map((c) => ({ resident: c.isResidentCredential, domain: c.rpId }))).toEqual([
      { resident: true, domain: new URL(page.url()).hostname },
    ]);
    await settings.getByRole("button", { name: "Rename Passkey 1" }).click();
    await settings.getByRole("textbox", { name: "Passkey name" }).fill("Travel key");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(settings.getByText("Travel key", { exact: true })).toBeVisible();
    await fitsOnPhone(settings);

    await context.clearCookies();
    // Chromium's virtual authenticator automatically selects a resident key.
    // Check autofill separately so manual login never races a completed login.
    if (await page.evaluate(() => PublicKeyCredential.isConditionalMediationAvailable?.())) {
      await page.addInitScript(() => {
        const get = navigator.credentials.get.bind(navigator.credentials);
        navigator.credentials.get = (options) => {
          if (options?.mediation === "conditional" && options.publicKey)
            sessionStorage.setItem("passkey-autofill", "requested");
          return get(options);
        };
      });
      await page.goto("/auth/sign-in");
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 15000 });
      expect(await page.evaluate(() => sessionStorage.getItem("passkey-autofill"))).toBe(
        "requested"
      );
      await context.clearCookies();
    }
    await page.addInitScript(() => {
      PublicKeyCredential.isConditionalMediationAvailable = async () => false;
    });
    await page.goto("/auth/sign-in");
    await expect(page.locator('input[autocomplete="username webauthn"]')).toHaveValue("");
    const login = page.getByRole("button", { name: "Use a passkey" });
    await fitsOnPhone(login);
    await login.click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 15000 });
    await page.goto("/profile");
    await expect(settings.getByText("Travel key", { exact: true })).toBeVisible();
    await expect(settings.getByText("Current method", { exact: true })).toBeVisible();
    expect(
      (
        await pool.query(
          `SELECT 1 FROM "Passkey" p JOIN "SignInMethod" m ON m.id=p.id
      WHERE m."userId"=$1 AND p."lastUsedAt" IS NOT NULL`,
          [userId]
        )
      ).rowCount
    ).toBe(1);

    // Expire only the recent proof. The existing session must survive a fresh identity check.
    const expired = await pool.query(
      `UPDATE "Session" SET "authenticatedAt"=now()-interval '16 minutes'
       WHERE "userId"=$1 AND "methodId" IN (SELECT id FROM "Passkey") RETURNING id`,
      [userId]
    );
    await page.reload();
    await expect(
      settings.getByText("Confirm your identity to manage your sign-in methods.")
    ).toBeVisible();
    await expect(create).toBeHidden();
    await settings.getByRole("button", { name: "Confirm your identity" }).click();
    const picker = settings.getByRole("combobox", { name: "Confirm your identity" });
    await picker.selectOption({ label: "Travel key" });
    await fitsOnPhone(picker);
    await settings.getByRole("button", { name: "Verify with a passkey" }).click();
    await expect(create).toBeVisible({ timeout: 15000 });
    const renewed = await pool.query(
      `SELECT id FROM "Session" WHERE "userId"=$1 AND "authenticatedAt" > now() - interval '1 minute'`,
      [userId]
    );
    expect(renewed.rowCount).toBe(1);
    expect(expired.rows.map((row) => row.id)).toContain(renewed.rows[0].id);
  } finally {
    if (!page.isClosed())
      await client.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
    await pool.query('DELETE FROM "User" WHERE id=$1', [userId]);
    await pool.end();
  }
});
