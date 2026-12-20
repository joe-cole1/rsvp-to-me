"use client";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import {
  cancelAccountDeletion,
  deleteUserAccount,
  deleteUserAccountImmediately,
  getAdminUsers,
  updateUserRole,
} from "@/app/actions/admin";
import type { AdminPage } from "@/lib/admin-pagination";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Field";
import { CreateUserModal } from "./CreateUserModal";
import { ListPagination } from "./ListPagination";
import type { AdminUser, Confirm, SetAdminFeedback } from "./types";
import { useAdminAction } from "./useAdminAction";
import { useAdminPagedList } from "./useAdminPagedList";

type UserFilters = {
  search: string;
  role: "ALL" | "HOST" | "GUEST" | "ADMIN";
  status: "ALL" | "PENDING_DELETE" | "ACTIVE" | "DELETED";
};
// The admin page server-renders exactly this first page.
const INITIAL_FILTERS: UserFilters = { search: "", role: "ALL", status: "ACTIVE" };
const loadUsers = ({ search, role, status }: UserFilters, page: number) =>
  getAdminUsers(search, page, { role, status });

export function UsersTab({
  initialUsers,
  sessionUserId,
  confirm,
  setFeedback,
}: {
  initialUsers: AdminPage<AdminUser>;
  sessionUserId?: string;
  confirm: Confirm;
  setFeedback: SetAdminFeedback;
}) {
  const tr = useTranslations("Ui.Admin");
  const locale = useLocale();
  const { items, filters, setFilters, mutate, pagination } = useAdminPagedList(
    initialUsers,
    INITIAL_FILTERS,
    loadUsers
  );
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [, run] = useAdminAction(setFeedback);
  const patchUser = (userId: string, patch: Partial<AdminUser>) =>
    mutate((users) => users.map((u) => (u.id === userId ? { ...u, ...patch } : u)));

  const handleRoleChange = (userId: string, newRole: AdminUser["role"]) =>
    run(async () => {
      const res = await updateUserRole(userId, newRole);
      if (res.success) {
        patchUser(userId, { role: newRole });
        setFeedback({ type: "success", message: tr("userRoleUpdatedSuccessfully") });
      }
    }, tr("failedToUpdateRole"));

  const handleUserDelete = async (userId: string, name: string) => {
    const ok = await confirm({
      title: tr("scheduleDeletionTitle", { name }),
      message: tr("scheduleDeletionMessage"),
      confirmLabel: tr("scheduleDeletionAction"),
    });
    if (!ok) return;
    run(async () => {
      const res = await deleteUserAccount(userId);
      if ("blocked" in res && res.blocked) {
        const titles = res.events.map((e) => `"${e.title}"`).join(", ");
        setFeedback({
          type: "error",
          message: tr("cannotScheduleDeletionValue0HasUpcomingPublishedEventsValue1Message", {
            value0: name,
            value1: titles,
          }),
        });
        return;
      }
      if (res.success) {
        const scheduledAt = new Date(res.scheduledAt);
        patchUser(userId, { deletionRequestedAt: new Date(), deletionScheduledAt: scheduledAt });
        setFeedback({
          type: "success",
          message: tr("value0SAccountScheduledForDeletionOnValue1Message", {
            value0: name,
            value1: scheduledAt.toLocaleDateString(locale),
          }),
        });
      } else {
        setFeedback({ type: "error", message: tr("failedToScheduleDeletion") });
      }
    }, tr("failedToScheduleDeletion"));
  };

  const handleCancelDeletion = (userId: string, name: string) =>
    run(async () => {
      const res = await cancelAccountDeletion(userId);
      if (res.success) {
        patchUser(userId, { deletionRequestedAt: null, deletionScheduledAt: null });
        setFeedback({
          type: "success",
          message: tr("value0SAccountHasBeenRestoredMessage", { value0: name }),
        });
      } else {
        setFeedback({ type: "error", message: tr("failedToCancelDeletion") });
      }
    }, tr("failedToCancelDeletion"));

  const handleUserDeleteImmediately = async (userId: string, name: string) => {
    const ok = await confirm({
      title: tr("deleteNowTitle", { name }),
      message: tr("deleteNowMessage"),
      confirmLabel: tr("deleteNowAction"),
    });
    if (!ok) return;
    run(async () => {
      const res = await deleteUserAccountImmediately(userId);
      if (res.success) {
        patchUser(userId, {
          name: tr("deletedUser"),
          email: null,
          phone: null,
          role: "GUEST",
          deletionRequestedAt: null,
          deletionScheduledAt: null,
        });
        setFeedback({
          type: "success",
          message: tr("value0SAccountHasBeenPermanentlyDeletedAnonymizedMessage", {
            value0: name,
          }),
        });
      }
    }, tr("failedToDeleteImmediately"));
  };

  return (
    <div aria-busy={pagination.loading}>
      <CreateUserModal
        open={createUserOpen}
        onClose={() => setCreateUserOpen(false)}
        onCreated={() => pagination.onPage(1)}
        setFeedback={setFeedback}
      />
      <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
        <div style={{ display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
          <Input
            theme={T}
            type="text"
            aria-label={tr("searchUsersByNameEmailOrPhone")}
            placeholder={tr("searchUsersByNameEmailOrPhone")}
            value={filters.search}
            onChange={(e) => setFilters({ search: e.target.value })}
            style={{ flex: "1 1 200px", width: "auto" }}
          />

          <Field theme={T} label={tr("roleFilterLabel")} style={{ marginBottom: 0 }}>
            <Select
              theme={T}
              value={filters.role}
              onChange={(e) => setFilters({ role: e.target.value as UserFilters["role"] })}
              style={{ width: "auto", minWidth: "130px" }}
            >
              <option value="ALL">{tr("allRoles")}</option>
              <option value="ADMIN">{tr("admin")}</option>
              <option value="HOST">{tr("host")}</option>
              <option value="GUEST">{tr("guest")}</option>
            </Select>
          </Field>

          <Field theme={T} label={tr("statusFilterLabel")} style={{ marginBottom: 0 }}>
            <Select
              theme={T}
              value={filters.status}
              onChange={(e) => setFilters({ status: e.target.value as UserFilters["status"] })}
              style={{ width: "auto", minWidth: "160px" }}
            >
              <option value="ALL">{tr("allStatuses")}</option>
              <option value="ACTIVE">{tr("active")}</option>
              <option value="PENDING_DELETE">{tr("pendingDeletion")}</option>
              <option value="DELETED">{tr("deletedAnonymized")}</option>
            </Select>
          </Field>

          <Button
            theme={T}
            variant="primary"
            onClick={() => setCreateUserOpen(true)}
            style={{ whiteSpace: "nowrap" }}
          >
            {tr("createUser")}
          </Button>
        </div>

        {/* Data table: a header row on wide cards; under 480px of card width each row
          stacks into label and value pairs (.rsvp-table in app/globals.css), so the
          page never scrolls sideways. Roles keep the table semantics once rows stack. */}
        <div
          className="rsvp-table-wrap"
          style={
            {
              ...appCardStyle,
              "--rsvp-table-label": T.textSecondary,
              "--rsvp-table-rule": APP_SHELL.navBorder,
            } as React.CSSProperties
          }
        >
          <table role="table" className="rsvp-table" style={{ fontSize: "14px" }}>
            <thead role="rowgroup">
              <tr role="row" style={{ color: T.textSecondary }}>
                <th role="columnheader">{tr("user")}</th>
                <th role="columnheader">{tr("contact")}</th>
                <th role="columnheader">{tr("role")}</th>
                <th role="columnheader" className="rsvp-table-end">
                  {tr("actions")}
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {items.length === 0 ? (
                <tr role="row">
                  <td
                    role="cell"
                    colSpan={4}
                    style={{ padding: "32px", textAlign: "center", color: T.textSecondary }}
                  >
                    {tr("noUsersFound")}
                  </td>
                </tr>
              ) : (
                items.map((u) => (
                  <tr role="row" key={u.id}>
                    <td role="cell" data-label={tr("user")}>
                      <div style={{ fontWeight: 700, color: T.textPrimary }}>
                        {u.name || tr("unnamedUser")}
                      </div>
                      <div style={{ fontSize: "12px", color: T.textMuted }}>
                        {tr("registeredOn", {
                          date: new Date(u.createdAt).toLocaleDateString(locale),
                        })}
                      </div>
                      {u.deletionScheduledAt && (
                        <div
                          style={{
                            fontSize: "12px",
                            color: T.status.error.text,
                            fontWeight: 600,
                            marginTop: "4px",
                          }}
                        >
                          {tr("deletionRequestedOn")}{" "}
                          {u.deletionRequestedAt
                            ? new Date(u.deletionRequestedAt).toLocaleDateString(locale)
                            : "unknown"}{" "}
                          {tr("scheduledFor")}
                          {new Date(u.deletionScheduledAt).toLocaleDateString(locale)}
                        </div>
                      )}
                    </td>
                    <td role="cell" data-label={tr("contact")}>
                      <div style={{ color: T.textPrimary, overflowWrap: "anywhere" }}>
                        {u.email || "-"}
                      </div>
                      <div style={{ fontSize: "12px", color: T.textSecondary }}>
                        {u.phone || "-"}
                      </div>
                    </td>
                    <td role="cell" data-label={tr("role")}>
                      <Select
                        theme={T}
                        aria-label={tr("role")}
                        value={u.role}
                        onChange={(e) =>
                          handleRoleChange(u.id, e.target.value as "GUEST" | "HOST" | "ADMIN")
                        }
                        disabled={u.id === sessionUserId}
                        style={{ width: "auto" }}
                      >
                        <option value="GUEST">{tr("guest")}</option>
                        <option value="HOST">{tr("host")}</option>
                        <option value="ADMIN">{tr("admin")}</option>
                      </Select>
                    </td>
                    <td role="cell" data-label={tr("actions")} className="rsvp-table-end">
                      {u.id === sessionUserId ? (
                        <span
                          style={{
                            color: T.textSecondary,
                            fontSize: "13px",
                            fontStyle: "italic",
                          }}
                        >
                          {tr("currentSession")}
                        </span>
                      ) : u.deletedAt ? null : u.deletionScheduledAt ? ( // Already deleted / anonymized user: show nothing
                        <div
                          className="rsvp-table-actions"
                          style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}
                        >
                          <Button
                            theme={T}
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              handleCancelDeletion(u.id, u.name || u.email || tr("unknownUser"))
                            }
                          >
                            {tr("restore")}
                          </Button>
                          <Button
                            theme={T}
                            variant="destructive"
                            size="sm"
                            onClick={() =>
                              handleUserDeleteImmediately(
                                u.id,
                                u.name || u.email || tr("unknownUser")
                              )
                            }
                          >
                            {tr("deleteNow")}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          theme={T}
                          variant="destructive"
                          size="sm"
                          onClick={() =>
                            handleUserDelete(u.id, u.name || u.email || tr("unknownUser"))
                          }
                        >
                          {tr("delete")}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      <ListPagination {...pagination} />
    </div>
  );
}
