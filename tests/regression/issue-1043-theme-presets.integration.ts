// Issue #1043 — Even after adding assertAdmin() to getThemePresets(),
// getActiveThemePresets() still returned every ThemePreset column, leaking
// admin-only originalSnapshot and defaultSnapshot JSON to non-admin hosts.
//
// Fix: explicitly select only the 12 live preset fields needed by the host
// editor in getActiveThemePresets() and verify against persisted active and
// inactive ThemePreset rows in PostgreSQL.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const h = vi.hoisted(() => ({
  session: null as null | { userId: string; role: "GUEST" | "HOST" | "ADMIN"; email?: string },
}));

vi.mock("@/lib/session", () => ({ getSession: async () => h.session }));

import { getThemePresets } from "@/app/actions/admin/themePresets";
import { getActiveThemePresets } from "@/app/actions/event/settings";

const ORIG_SENTINEL = "admin-only-original-snapshot-sentinel";
const DEF_SENTINEL = "admin-only-default-snapshot-sentinel";

describe("#1043: persisted ThemePreset snapshot isolation (PostgreSQL)", () => {
  beforeEach(async () => {
    await truncateAll();
    h.session = null;
    await db.themePreset.createMany({
      data: [
        {
          id: "active-preset",
          name: "Ocean Live",
          emoji: "🌊",
          base: "DARK",
          gradientFrom: "#001122",
          gradientTo: "#003344",
          accentColor: "#00aaff",
          active: true,
          sortOrder: 0,
          originalSnapshot: { name: ORIG_SENTINEL },
          defaultSnapshot: { name: DEF_SENTINEL },
        },
        {
          id: "inactive-preset",
          name: "Hidden Draft Theme",
          emoji: "🙈",
          base: "SOFT",
          gradientFrom: "#ffffff",
          gradientTo: "#eeeeee",
          accentColor: "#999999",
          active: false,
          sortOrder: 1,
          originalSnapshot: { name: "inactive-orig-sentinel" },
          defaultSnapshot: { name: "inactive-def-sentinel" },
        },
      ],
    });
  });

  it("omits inactive presets and admin-only snapshots from getActiveThemePresets()", async () => {
    for (const session of [
      null,
      { userId: "host-1", role: "HOST" as const, email: "host@example.test" },
    ]) {
      h.session = session;
      const rows = await getActiveThemePresets();
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe("active-preset");
      expect(rows[0]).not.toHaveProperty("originalSnapshot");
      expect(rows[0]).not.toHaveProperty("defaultSnapshot");
      expect(JSON.stringify(rows)).not.toContain(ORIG_SENTINEL);
      expect(JSON.stringify(rows)).not.toContain(DEF_SENTINEL);
      expect(JSON.stringify(rows)).not.toContain("inactive-preset");
    }
  });

  it("restricts getThemePresets() (including snapshots and inactive rows) to ADMIN", async () => {
    h.session = { userId: "host-1", role: "HOST", email: "host@example.test" };
    await expect(getThemePresets()).rejects.toThrow("Forbidden: Admin access required");

    h.session = { userId: "admin-1", role: "ADMIN", email: "admin@example.test" };
    const rows = await getThemePresets();
    expect(rows.map((row) => row.id)).toEqual(["active-preset", "inactive-preset"]);
    expect(rows[0].originalSnapshot).toEqual({ name: ORIG_SENTINEL });
    expect(rows[0].defaultSnapshot).toEqual({ name: DEF_SENTINEL });
  });
});
