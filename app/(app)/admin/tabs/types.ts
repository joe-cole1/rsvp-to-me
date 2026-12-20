import type { Dispatch, SetStateAction } from "react";
import type { useConfirm } from "@/components/ui/ConfirmDialog";
import type { ThemePresetFields } from "@/lib/theme-preset-presentation";
// ── Shared types for the Admin panel tabs ──────────────────────────────────

export interface AdminStats {
  totalUsers: number;
  totalEvents: number;
  totalRsvps: number;
  totalCheckIns: number;
  totalInviteCodes: number;
}

export interface AdminUser {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  role: "GUEST" | "HOST" | "ADMIN";
  createdAt: Date;
  deletedAt?: Date | null;
  deletionRequestedAt: Date | null;
  deletionScheduledAt: Date | null;
  _count: {
    events: number;
    rsvps: number;
  };
}

export interface AdminEvent {
  id: string;
  title: string;
  slug: string;
  startAt: Date;
  status: string;
  visibility: string;
  rsvpEnabled?: boolean;
  hostName: string;
  hostEmail: string;
  rsvpCount: number;
}

export interface AdminInviteCode {
  id: string;
  code: string;
  uses: number;
  maxUses: number | null;
  expiresAt: Date | null;
  note: string | null;
  createdAt: Date;
}

export type { BackupFile } from "@/lib/backup";

export interface BackupConfig {
  backup_schedule: string;
  backup_keep_count: number;
  last_backup_time: string;
}

export interface AdminThemePreset extends ThemePresetFields {
  id: string;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  originalSnapshot: unknown;
  defaultSnapshot: unknown;
}

export type ThemePresetFormState = ThemePresetFields & { id?: string };

export type AdminFeedback = { type: "success" | "warning" | "error"; message: string };
export type SetAdminFeedback = Dispatch<SetStateAction<AdminFeedback | null>>;
export type Confirm = ReturnType<typeof useConfirm>["confirm"];
export type SystemConfig = Record<string, string>;
export type SetSystemConfig = Dispatch<SetStateAction<SystemConfig>>;

/** Every admin tab, in navigation order. */
export const ADMIN_TABS = [
  "overview",
  "users",
  "events",
  "defaults",
  "invites",
  "signin",
  "notifications",
  "themes",
  "backups",
  "docs",
] as const;
export type TabId = (typeof ADMIN_TABS)[number];
