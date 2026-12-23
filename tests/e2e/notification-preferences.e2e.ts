import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { sealData } from "iron-session";
import { waitForReactHandlers } from "./csp-helpers";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let hostId: string, eventId: string, slug: string, rsvpId: string, editToken: string;
test.beforeEach(async () => {
  hostId = randomUUID();
  eventId = randomUUID();
  slug = `e2e-notification-${randomUUID()}`;
  rsvpId = randomUUID();
  editToken = randomUUID();
  await pool.query(
    `INSERT INTO "User" (id,email,name,role,"createdAt") VALUES ($1,$2,'Notification Test Host','HOST',now())`,
    [hostId, `e2e-notification-${hostId}@test.internal`]
  );
  await pool.query(
    `INSERT INTO "Event" (id,slug,title,"hostId","startAt",status,visibility,"createdAt","updatedAt") VALUES ($1,$2,'Notification Test Event',$3,'2099-01-01','PUBLISHED','PRIVATE',now(),now())`,
    [eventId, slug, hostId]
  );
  await pool.query(
    `INSERT INTO "RSVP" (id,"eventId","guestName","guestEmail",status,"editToken","createdAt","updatedAt") VALUES ($1,$2,'Notification Test Guest','guest@example.com','GOING',$3,now(),now())`,
    [rsvpId, eventId, editToken]
  );
  await pool.query(
    `INSERT INTO "RsvpContact" (id,"eventId","rsvpId",channel,destination) VALUES ($1,$2,$3,'email','guest@example.com')`,
    [randomUUID(), eventId, rsvpId]
  );
});
test.afterEach(async () => {
  await pool.query('DELETE FROM "Event" WHERE id=$1', [eventId]);
  await pool.query('DELETE FROM "User" WHERE id=$1', [hostId]);
});
test.afterAll(async () => pool.end());
async function signIn(page: Page, role: "HOST" | "ADMIN" = "HOST") {
  if (role === "ADMIN") await pool.query(`UPDATE "User" SET role='ADMIN' WHERE id=$1`, [hostId]);
  const session = randomUUID();
  await pool.query(
    'INSERT INTO "Session" (id,token,"userId","expiresAt","createdAt") VALUES ($1,$1,$2,now()+interval \'1 day\',now())',
    [session, hostId]
  );
  const cookie = await sealData(
    {
      userId: hostId,
      email: `e2e-notification-${hostId}@test.internal`,
      role,
      sessionId: session,
    },
    { password: process.env.SESSION_SECRET!, ttl: 86400 }
  );
  await page.context().addCookies([
    {
      name: "rsvp-session",
      value: cookie,
      domain: new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000").hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: false,
    },
  ]);
}
const settingsCount = async (column: "rsvpId" | "userId", value: string) =>
  (
    await pool.query(
      `SELECT count(*)::int AS count FROM "NotificationSettings" WHERE "${column}"=$1`,
      [value]
    )
  ).rows[0].count;
test("#995 organizer edits do not expose guest capabilities or additional contacts", async ({
  page,
  request,
}) => {
  await pool.query(
    `INSERT INTO "RsvpContact" (id,"eventId","rsvpId",channel,destination) VALUES ($1,$2,$3,'signal','+15559999888')`,
    [randomUUID(), eventId, rsvpId]
  );
  await signIn(page);
  const res = await page.goto(`/e/${slug}/guests`);
  const markup = await res!.text();
  expect(markup.includes(editToken)).toBe(false);
  expect(markup.includes("+15559999888")).toBe(false);
  const link = page.locator(`a[href*="organizerRsvp=${rsvpId}"]`).first();
  await expect(link).toBeAttached();
  const url = await link.getAttribute("href");
  expect((await request.get(url!, { maxRedirects: 0 })).status()).not.toBe(200);
  await page.goto(url!);
  await expect(page.locator('input[name="name"]')).toHaveValue("Notification Test Guest");
});
test("#995 legacy admin bookmarks share notification gateways", async ({ page }) => {
  await signIn(page, "ADMIN");
  for (const tab of ["sms", "email"]) {
    await page.goto("/admin?tab=" + tab);
    await expect(page.locator('select:has(option[value="signal"])')).toBeVisible();
  }
});
test("unsigned guest sees the page without channels it cannot use", async ({ page }) => {
  await page.goto(`/e/${slug}/notifications?token=${editToken}`);
  await expect(
    page.getByRole("heading", { name: "Notifications for Notification Test Event" })
  ).toBeVisible();
  // The local SMTP sink offers email. SMS is unavailable; an unsigned guest has
  // no profile to follow. Zero-channel states retain separate regression coverage.
  await expect(page.getByRole("checkbox")).toHaveCount(3);
  await expect(page.getByRole("checkbox", { name: /: Email$/ })).toHaveCount(3);
  await expect(page.getByRole("checkbox", { name: /: Text$/ })).toHaveCount(0);
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Save/ })).toHaveCount(0);
  expect(await settingsCount("rsvpId", rsvpId)).toBe(0);
});
test("private management rejects public IDs and wrong tokens and carries private headers", async ({
  page,
  request,
}) => {
  const valid = await request.get(`/e/${slug}/notifications?token=${editToken}`);
  expect(valid.status()).toBe(200);
  expect(valid.headers()["cache-control"]).toContain("no-store");
  expect(valid.headers()["referrer-policy"]).toBe("no-referrer");
  const bad = await request.get(`/e/${slug}/notifications?rsvpId=${rsvpId}`);
  expect(bad.status()).toBe(404);
  await page.goto(`/e/${slug}/notifications?token=${randomUUID()}`);
  await expect(
    page.getByRole("heading", { name: "Notifications for Notification Test Event" })
  ).toHaveCount(0);
});
test("profile hides channels the site does not offer and points to events", async ({ page }) => {
  await signIn(page);
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  // The local SMTP sink is offered; the unavailable text channel stays hidden.
  await expect(page.getByRole("checkbox")).toHaveCount(4);
  await expect(page.getByRole("checkbox", { name: /: Email$/ })).toHaveCount(4);
  await expect(page.getByRole("checkbox", { name: /: Text$/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Contact methods", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  // Single-event settings are a pointer, not an embedded picker.
  await expect(page.getByRole("heading", { name: "Settings for one event" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Choose an event" })).toHaveCount(0);
  // Viewing never writes settings.
  expect(await settingsCount("userId", hostId)).toBe(0);
});
// Root cause: contact errors were shown below the whole list, off screen on a phone.
test("a contact error shows in its form on a phone, using only the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await signIn(page);
  await page.goto("/profile");
  const add = page.getByRole("button", { name: "Add", exact: true });
  await waitForReactHandlers(add, ["onClick"], 30_000);
  await add.focus();
  await page.keyboard.press("Enter");
  const field = page.getByRole("textbox", { name: "Email address" });
  await field.focus();
  await page.keyboard.type("not-an-address");
  await page.keyboard.press("Tab");
  const send = page.getByRole("button", { name: "Send code", exact: true });
  await expect(send).toBeFocused();
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.keyboard.press("Enter");
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(alert.locator("..")).toBeFocused();
    const [above, error, below] = await Promise.all(
      [field, alert, send].map(async (item) => (await item.boundingBox())!)
    );
    expect(error.y).toBeGreaterThanOrEqual(above.y + above.height);
    expect(below.y).toBeGreaterThanOrEqual(error.y + error.height);
    // The next Tab reaches the button again, so a keyboard user can retry at once.
    await page.keyboard.press("Tab");
    await expect(send).toBeFocused();
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    )
  ).toBe(true);
});
test("shared reminder schedule labels and retains consumed state across switches", async ({
  page,
}) => {
  const slot = randomUUID();
  await pool.query(
    'INSERT INTO "NotificationSchedule" (id,"eventId","hoursBefore","consumedAt") VALUES ($1,$2,24,now())',
    [slot, eventId]
  );
  const read = async () =>
    (
      await pool.query(
        'SELECT enabled,"consumedAt","recipientRouting" FROM "NotificationSchedule" WHERE id=$1',
        [slot]
      )
    ).rows[0];
  await signIn(page);
  await page.goto(`/e/${slug}/settings?section=reminders`);
  await expect(page.getByRole("heading", { name: "Auto-Reminders", exact: true })).toBeVisible();
  const day = page.getByRole("switch", { name: "1 day before · already sent or skipped" });
  await day.click();
  await expect.poll(async () => (await read()).enabled).toBe(false);
  await day.click();
  await expect.poll(async () => (await read()).enabled).toBe(true);
  const row = await read();
  expect(row.recipientRouting).toBe(true);
  expect(row.consumedAt).not.toBeNull();
});
