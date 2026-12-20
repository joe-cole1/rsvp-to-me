import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { seedLoginProof } from "./login-proof";

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
];

// #1044 / F-10: every admin guide on /admin?tab=docs and every host guide on /help
// must fit within the viewport width on phones and tablets without horizontal page scroll.
test("all admin and host documentation guides fit within 375px, 390px, and 768px viewports", async ({
  page,
}) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = randomUUID();
  const email = `e2e-docs-${userId}@test.internal`;

  try {
    await pool.query(
      `INSERT INTO "User" (id, email, name, role, "createdAt") VALUES ($1, $2, 'Docs Checker', 'ADMIN', now())`,
      [userId, email]
    );
    const token = await seedLoginProof(pool, userId);
    await page.goto("/auth/verify?token=" + token + "&redirect=/admin%3Ftab%3Ddocs");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\?tab=docs/);

    const routes = [
      { url: "/admin?tab=docs", navName: "Help articles" },
      { url: "/help", navName: "Help articles" },
    ];

    for (const route of routes) {
      await page.goto(route.url);
      const nav = page.getByRole("navigation", { name: route.navName });
      await expect(nav).toBeVisible();
      const buttons = nav.getByRole("button");
      const count = await buttons.count();
      expect(count).toBeGreaterThan(0);

      const article = page.locator("article.md-body");
      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        for (let i = 0; i < count; i++) {
          const btn = buttons.nth(i);
          const label = (await btn.innerText()).trim();
          const wasCurrent = (await btn.getAttribute("aria-current")) === "true";
          const prevText = (await article.innerText()).trim();
          await btn.click();
          await expect(btn).toHaveAttribute("aria-current", "true");
          await expect(article).toBeVisible();
          if (!wasCurrent) {
            await expect.poll(async () => (await article.innerText()).trim()).not.toBe(prevText);
          }
          expect(
            (await article.innerText()).trim().length,
            `${route.url} guide "${label}" rendered empty content`
          ).toBeGreaterThan(0);

          const metrics = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          expect(
            metrics.scrollWidth,
            `${route.url} guide "${label}" overflowed at ${vp.width}px (${metrics.scrollWidth} > ${metrics.innerWidth})`
          ).toBeLessThanOrEqual(metrics.innerWidth);
        }
      }
    }
  } finally {
    await pool.query('DELETE FROM "User" WHERE id=$1', [userId]).catch(() => {});
    await pool.end();
  }
});
