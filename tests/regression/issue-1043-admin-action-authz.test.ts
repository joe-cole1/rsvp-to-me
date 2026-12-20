// Issue #1043 — getThemePresets() was exported from app/actions/admin/themePresets.ts
// without an assertAdmin() check. Exported Server Actions are callable endpoints,
// so any caller (including unauthenticated visitors) could invoke getThemePresets()
// and read inactive presets and saved defaults.
//
// Fix: require `await assertAdmin()` at the top of `getThemePresets()` and verify
// every exported function from every `"use server"` module under `app/actions/admin/`
// rejects unauthenticated and non-admin callers before touching the database.

import "@/tests/helpers/english-request-locale";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  themePresetFindMany: vi.fn(),
  dbAccess: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined, set: vi.fn() }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));
vi.mock("@/lib/session", () => ({ getSession: h.getSession }));
vi.mock("@/lib/db", () => {
  const rejectDb = (name: string) => () => {
    h.dbAccess(name);
    throw new Error(`Unexpected DB call: ${name}`);
  };
  const tableProxy = (table: string) =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (table === "themePreset" && prop === "findMany") return h.themePresetFindMany;
          return rejectDb(`${table}.${String(prop)}`);
        },
      }
    );
  return {
    db: new Proxy(
      {
        $transaction: rejectDb("$transaction"),
        $queryRaw: rejectDb("$queryRaw"),
        $executeRaw: rejectDb("$executeRaw"),
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          return tableProxy(String(prop));
        },
      }
    ),
  };
});

import * as adminBarrel from "@/app/actions/admin";
import { getThemePresets } from "@/app/actions/admin/themePresets";
import { getActiveThemePresets } from "@/app/actions/event/settings";

const adminActionsDir = path.resolve(process.cwd(), "app/actions/admin");

function findAdminServerActionFiles() {
  return fs
    .readdirSync(adminActionsDir)
    .filter((name) => name.endsWith(".ts"))
    .filter((name) => {
      const source = fs.readFileSync(path.join(adminActionsDir, name), "utf8");
      return /^\s*["']use server["'];?/m.test(source);
    })
    .sort();
}

describe("#1043: every admin Server Action requires assertAdmin()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getSession.mockResolvedValue(null);
    h.themePresetFindMany.mockResolvedValue([]);
  });

  it("covers all re-exported admin actions and rejects unauthenticated and non-admin callers", async () => {
    const files = findAdminServerActionFiles();
    expect(files.length).toBeGreaterThan(0);

    const discovered = new Map<string, (...args: unknown[]) => unknown>();
    for (const file of files) {
      const mod = (await import(path.join(adminActionsDir, file))) as Record<string, unknown>;
      for (const [exportName, value] of Object.entries(mod)) {
        if (typeof value === "function") {
          discovered.set(`${file}#${exportName}`, value as (...args: unknown[]) => unknown);
        }
      }
    }

    const barrelNames = Object.entries(adminBarrel)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    const discoveredNames = new Set([...discovered.keys()].map((key) => key.split("#")[1]));
    for (const name of barrelNames) {
      expect(discoveredNames.has(name)).toBe(true);
    }

    const unauthorizedCallers = [
      ["signed out", null],
      ["guest", { userId: "guest-1", role: "GUEST", sessionId: "s-guest" }],
      ["host", { userId: "host-1", role: "HOST", sessionId: "s-host" }],
    ] as const;

    for (const [label, session] of unauthorizedCallers) {
      h.getSession.mockResolvedValue(session);
      for (const [actionName, action] of discovered.entries()) {
        await expect(action(), `${actionName} for ${label}`).rejects.toThrow(
          /Forbidden: Admin access required/
        );
      }
    }

    expect(h.themePresetFindMany).not.toHaveBeenCalled();
    expect(h.dbAccess).not.toHaveBeenCalled();
  });

  it("allows an ADMIN to read all theme presets via getThemePresets()", async () => {
    const rows = [{ id: "preset-1", name: "Midnight", active: false }];
    h.getSession.mockResolvedValue({ userId: "admin-1", role: "ADMIN", sessionId: "s-admin" });
    h.themePresetFindMany.mockResolvedValue(rows);

    await expect(getThemePresets()).resolves.toEqual(rows);
    expect(h.themePresetFindMany).toHaveBeenCalledWith({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
  });

  it("keeps getActiveThemePresets() scoped to active live preset fields without admin snapshots", async () => {
    const activeRows = [{ id: "preset-active", name: "Ocean" }];
    h.getSession.mockResolvedValue({ userId: "host-1", role: "HOST", sessionId: "s-host" });
    h.themePresetFindMany.mockResolvedValue(activeRows);

    await expect(getActiveThemePresets()).resolves.toEqual(activeRows);
    expect(h.themePresetFindMany).toHaveBeenCalledWith({
      where: { active: true },
      select: {
        id: true,
        name: true,
        emoji: true,
        base: true,
        gradientFrom: true,
        gradientTo: true,
        accentColor: true,
        seasonal: true,
        month: true,
        cardOpacity: true,
        fontId: true,
        presentation: true,
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    const callSelect = h.themePresetFindMany.mock.calls[0][0].select;
    expect(callSelect).not.toHaveProperty("originalSnapshot");
    expect(callSelect).not.toHaveProperty("defaultSnapshot");
  });
});
