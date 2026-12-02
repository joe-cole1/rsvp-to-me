import fs from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { E2E_HOST_EMAIL, PUBLIC_EVENT_SLUG, readAuthCookies } from "./fixtures";

// #342: pages (through Proxy) and API routes (through their logging wrapper)
// return a request ID, and a valid upstream ID is kept.
test("pages and API routes return a request ID", async ({ request }) => {
  const page = await request.get("/", { headers: { "x-request-id": "e2e-upstream-0001" } });
  expect(page.headers()["x-request-id"]).toBe("e2e-upstream-0001");

  const api = await request.get("/api/health");
  expect(api.status()).toBe(200);
  expect(api.headers()["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);

  const forged = await request.get("/api/health", { headers: { "x-request-id": "bad id" } });
  expect(forged.headers()["x-request-id"]).not.toBe("bad id");
});

// #346: a signed-in user downloads their own data from Profile.
test("Profile downloads the signed-in account's data", async ({ page, context, request }) => {
  const anonymous = await request.get("/api/account/export");
  expect(anonymous.status()).toBe(401);

  await context.addCookies(readAuthCookies());
  await page.goto("/profile");

  const card = page.getByRole("heading", { name: "Your data" });
  await expect(card).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my data" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^rsvp-to-me-account-\d{4}-\d{2}-\d{2}\.json$/);

  const text = await fs.readFile((await download.path())!, "utf8");
  const data = JSON.parse(text) as {
    format: string;
    account: { email: string };
    hostedEvents: { slug: string }[];
  };
  expect(data.format).toBe("rsvp-to-me.account-export");
  expect(data.account.email).toBe(E2E_HOST_EMAIL);
  expect(data.hostedEvents.map((event) => event.slug)).toContain(PUBLIC_EVENT_SLUG);
  expect(text).not.toMatch(/editToken|passwordHash|secretHash/);
});
