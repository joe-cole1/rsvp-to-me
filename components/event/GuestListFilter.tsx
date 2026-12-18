"use client";

import { useTranslations, useLocale } from "next-intl";

import { useState, useTransition, type CSSProperties } from "react";
import type { ResolvedTheme } from "@/lib/theme";
import {
  approveRsvp,
  checkInRsvp,
  deleteInvitationAsHost,
  declineRsvp,
  deleteRsvpAsHost,
  undoCheckIn,
} from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button, buttonProps } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Field";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import {
  GUEST_DISPLAY_ROWS,
  GUEST_RSVP_GROUPS,
  guestCountLabel,
  resolveGuestRsvpDisplay,
  showGuestResponseTotal,
  type GuestRsvpDisplayFields,
} from "@/lib/guestRsvpDisplay";
import { formatRsvpAnswerForDisplay } from "@/lib/rsvp-fields";
import { CheckInButton, EditRemoveActions } from "./guest-list/GuestCard";
import { GuestRow } from "./guest-list/GuestRow";
import { InvitedNameRow, InvitedRow } from "./guest-list/InvitedRow";
import { WalkInForm, type WalkInResult } from "./guest-list/WalkInForm";
import { toCheckIn, type CheckIn, type InvitedGuest, type Rsvp } from "./guest-list/types";
import { useResendInvite } from "./guest-list/useResendInvite";

type Filter =
  "ALL" | "CHECKED_IN" | "NOT_CHECKED_IN" | "GOING" | "MAYBE" | "NO" | "INVITED" | "PENDING";

/** The guest list's filters, search and data; the rows and forms live in guest-list/. */
export function GuestListFilter({
  going: initialGoing,
  maybe: initialMaybe,
  no: initialNo,
  pending: initialPending = [],
  invited: initialInvited,
  guestInvited = [],
  isHost,
  eventId,
  slug,
  timezone,
  channelConfig,
  guestRsvpDisplay,
  t,
}: {
  going: Rsvp[];
  maybe: Rsvp[];
  no: Rsvp[];
  pending?: Rsvp[];
  invited: InvitedGuest[];
  /** Guest view only: invited names the host chose to show (no contact data). */
  guestInvited?: { id: string; guestName: string }[];
  isHost: boolean;
  eventId: string;
  slug: string;
  timezone: string;
  channelConfig: { email: boolean; sms: boolean };
  guestRsvpDisplay?: Partial<GuestRsvpDisplayFields>;
  t: ResolvedTheme;
}) {
  const shared = useTranslations("Ui.Event.shared");
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const locale = useLocale();
  const { confirm, dialog: confirmDialog } = useConfirm(t);

  const [filter, setFilter] = useState<Filter>("ALL");
  const [rsvps, setRsvps] = useState([...initialGoing, ...initialMaybe, ...initialNo]);
  const [pending, setPending] = useState(initialPending);
  const [invited, setInvited] = useState(initialInvited);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [checkInPendingId, setCheckInPendingId] = useState<string | null>(null);
  const [undoConfirmId, setUndoConfirmId] = useState<string | null>(null);
  const [showWalkIn, setShowWalkIn] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const { runWithCaptcha } = useCaptcha();
  const resendInvite = useResendInvite(eventId);
  const display = resolveGuestRsvpDisplay(guestRsvpDisplay, isHost);

  const going = rsvps.filter((r) => r.status === "GOING");
  const maybe = rsvps.filter((r) => r.status === "MAYBE");
  const no = rsvps.filter((r) => r.status === "NO");
  const allRsvps = [...going, ...maybe, ...no];
  const attendanceRsvps = [...allRsvps, ...pending];
  const checkableInvited = invited.filter((guest) => guest.rsvpId);
  const parties = [...attendanceRsvps, ...checkableInvited];
  const checkedInParties = parties.filter((party) => party.checkIn);
  const peopleIn = (list: { plusOneCount?: number }[]) =>
    list.reduce((sum, party) => sum + 1 + (party.plusOneCount ?? 0), 0);

  const query = search.trim().toLowerCase();
  const matches = (...values: (string | null | undefined)[]) =>
    !query || values.some((value) => value?.toLowerCase().includes(query));

  const rsvpsByFilter: Record<Filter, Rsvp[]> = {
    ALL: allRsvps,
    CHECKED_IN: attendanceRsvps.filter((r) => r.checkIn),
    NOT_CHECKED_IN: attendanceRsvps.filter((r) => !r.checkIn),
    GOING: going,
    MAYBE: maybe,
    NO: no,
    PENDING: pending,
    INVITED: [],
  };
  const displayedRsvps = rsvpsByFilter[filter]
    .filter(
      (r) =>
        isHost ||
        (r.status !== "INVITED" &&
          display[r.status].list !== "HIDDEN" &&
          (filter !== "ALL" || display[r.status].list === "EXPANDED"))
    )
    .filter((r) =>
      matches(
        r.guestName,
        r.guestEmail,
        r.guestPhone,
        ...r.plusOneGuests,
        ...(isHost ? r.answers.map((a) => formatRsvpAnswerForDisplay(a.fieldType, a.value)) : [])
      )
    );

  const invitedByFilter: Partial<Record<Filter, InvitedGuest[]>> = {
    ALL: invited,
    INVITED: invited,
    CHECKED_IN: checkableInvited.filter((guest) => guest.checkIn),
    NOT_CHECKED_IN: checkableInvited.filter((guest) => !guest.checkIn),
  };
  const displayedInvited = isHost
    ? (invitedByFilter[filter] ?? []).filter((guest) => matches(guest.guestName, guest.sentTo))
    : [];
  // Guest view of Invited: names only, shown like any other response row.
  const shownGuestInvited =
    !isHost &&
    display.INVITED.list !== "HIDDEN" &&
    (filter === "INVITED" || (filter === "ALL" && display.INVITED.list === "EXPANDED"))
      ? guestInvited
      : [];
  const nothingShown =
    displayedRsvps.length + displayedInvited.length + shownGuestInvited.length === 0;

  const collapsedGroups =
    !isHost && filter === "ALL"
      ? GUEST_DISPLAY_ROWS.filter(
          ({ status }) =>
            display[status].list === "COLLAPSED" &&
            (status === "INVITED"
              ? guestInvited.length > 0
              : allRsvps.some((r) => r.status === status))
        )
      : [];

  const chips: { key: Filter; label: string; count: number | string | null }[] = [
    {
      key: "ALL",
      label: translate("all"),
      count: showGuestResponseTotal(display)
        ? allRsvps.length + (isHost ? invited.length : 0)
        : null,
    },
    ...(isHost
      ? [
          {
            key: "CHECKED_IN" as const,
            label: translate("arrived"),
            count: checkedInParties.length,
          },
          {
            key: "NOT_CHECKED_IN" as const,
            label: translate("notArrived"),
            count: parties.length - checkedInParties.length,
          },
          { key: "PENDING" as const, label: translate("pendingApproval"), count: pending.length },
        ]
      : []),
    ...GUEST_RSVP_GROUPS.filter(({ status }) => display[status].list !== "HIDDEN").map(
      ({ status }) => ({
        key: status,
        label: shared("guestStatuses." + status),
        count: guestCountLabel(rsvpsByFilter[status].length, display[status]),
      })
    ),
    ...(isHost || display.INVITED.list !== "HIDDEN"
      ? [
          {
            key: "INVITED" as const,
            label: translate("invited"),
            count: isHost ? invited.length : guestCountLabel(guestInvited.length, display.INVITED),
          },
        ]
      : []),
  ];
  const spokenCount = (count: number | string) =>
    typeof count === "string" && count.endsWith("+")
      ? shared("countAtLeast", { count: count.slice(0, -1) })
      : String(count);

  const remove = async (
    id: string,
    title: string,
    action: (id: string) => Promise<{ success: boolean }>
  ) => {
    const ok = await confirm({
      title,
      message: translate("cannotBeUndone"),
      confirmLabel: translate("remove"),
    });
    if (!ok) return;
    setRemovingId(id);
    startTransition(async () => {
      const result = await action(id);
      if (result.success) {
        setRsvps((prev) => prev.filter((r) => r.id !== id));
        setPending((prev) => prev.filter((r) => r.id !== id));
        setInvited((prev) => prev.filter((guest) => guest.id !== id));
      }
      setRemovingId(null);
    });
  };

  const handleApprove = (rsvp: Rsvp) => {
    startTransition(async () => {
      const res = await runWithCaptcha("rsvp_moderation", (token) =>
        approveRsvp(rsvp.id, undefined, token)
      );
      if (!res.success) return;
      setPending((prev) => prev.filter((r) => r.id !== rsvp.id));
      // INVITED: remove from pending only; page revalidates to show in Invited tab
      if (rsvp.status !== "INVITED") setRsvps((prev) => [...prev, rsvp]);
    });
  };

  const handleDecline = async (rsvpId: string) => {
    const ok = await confirm({
      title: translate("declineRequestTitle"),
      message: translate("declineRequestMessage"),
      confirmLabel: translate("decline"),
    });
    if (!ok) return;
    startTransition(async () => {
      const res = await runWithCaptcha("rsvp_moderation", (token) =>
        declineRsvp(rsvpId, undefined, token)
      );
      if (res.success) {
        setPending((prev) => prev.filter((r) => r.id !== rsvpId));
      }
    });
  };

  const setCheckIn = (rsvpId: string, checkIn: CheckIn | null) => {
    const update = (list: Rsvp[]) => list.map((r) => (r.id === rsvpId ? { ...r, checkIn } : r));
    setRsvps(update);
    setPending(update);
    setInvited((prev) =>
      prev.map((guest) => (guest.rsvpId === rsvpId ? { ...guest, checkIn } : guest))
    );
  };

  /** Checks a party in, or takes `current` back once the host has confirmed the undo. */
  const toggleCheckIn = (rsvpId: string, current: CheckIn | null) => {
    if (current && undoConfirmId !== rsvpId) {
      setUndoConfirmId(rsvpId);
      return;
    }
    if (current) setUndoConfirmId(null);
    setAttendanceError(null);
    setCheckInPendingId(rsvpId);
    setCheckIn(
      rsvpId,
      current ? null : { checkedInAt: new Date().toISOString(), checkedInBy: null }
    );
    startTransition(async () => {
      try {
        if (current) await undoCheckIn(rsvpId);
        else setCheckIn(rsvpId, toCheckIn((await checkInRsvp(rsvpId)).checkIn));
      } catch (error) {
        setCheckIn(rsvpId, current);
        setAttendanceError(
          error instanceof Error
            ? error.message
            : translate(current ? "unableUndoCheck" : "unableCheckParty")
        );
      } finally {
        setCheckInPendingId(null);
      }
    });
  };

  const handleWalkInAdded = (result: WalkInResult) => {
    setShowWalkIn(false);
    const checkIn = toCheckIn(result.checkIn);
    if (result.kind === "existing") {
      setCheckIn(result.rsvpId, checkIn);
      setFilter(!result.approved ? "PENDING" : result.status === "INVITED" ? "INVITED" : "ALL");
      setSearch(result.guestName);
      setHighlightedId(result.rsvpId);
      return;
    }
    const { rsvp } = result;
    setFilter("ALL");
    setRsvps((current) => [
      ...current,
      {
        ...rsvp,
        status: "GOING",
        createdAt: new Date(rsvp.createdAt).toISOString(),
        answers: [],
        plusOneGuests: [],
        user: null,
        checkIn,
      },
    ]);
    setSearch(rsvp.guestName);
    setHighlightedId(rsvp.id);
  };

  const checkInButton = (rsvpId: string, checkIn: CheckIn | null) => (
    <CheckInButton
      t={t}
      checkedIn={Boolean(checkIn)}
      saving={checkInPendingId === rsvpId}
      confirming={undoConfirmId === rsvpId}
      onToggle={() => toggleCheckIn(rsvpId, checkIn)}
    />
  );
  const emptyStyle: CSSProperties = {
    textAlign: "center",
    padding: "60px 20px",
    color: t.textMuted,
  };

  return (
    <>
      {confirmDialog}
      {isHost && (
        <div
          style={{
            background: t.cardBg,
            border: `1px solid ${t.cardBorder}`,
            borderRadius: "14px",
            padding: "16px",
            marginBottom: "16px",
          }}
        >
          <div style={{ fontWeight: 800, fontSize: "15px" }}>{translate("eventAttendance")}</div>
          <div style={{ color: t.textSecondary, fontSize: "13px", marginTop: "4px" }}>
            {translate("attendanceSummary", {
              checkedParties: checkedInParties.length,
              parties: parties.length,
              checkedPeople: peopleIn(checkedInParties),
              people: peopleIn(parties),
            })}
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "14px", flexWrap: "wrap" }}>
            <Input
              theme={t}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setHighlightedId(null);
              }}
              placeholder={translate("searchNameEmailPhone")}
              aria-label={translate("searchGuestList")}
              style={{ flex: "1 1 220px", width: "auto" }}
            />
            <a href={`/e/${slug}/guests.csv`} {...buttonProps(t, { variant: "secondary" })}>
              {translate("downloadCsv")}
            </a>
            <Button
              theme={t}
              variant={showWalkIn ? "secondary" : "primary"}
              aria-expanded={showWalkIn}
              onClick={() => setShowWalkIn((value) => !value)}
            >
              {showWalkIn ? translate("cancel") : translate("addWalk")}
            </Button>
          </div>
          <WalkInForm
            t={t}
            open={showWalkIn}
            eventId={eventId}
            channelConfig={channelConfig}
            onError={setAttendanceError}
            onAdded={handleWalkInAdded}
          />
          {attendanceError && (
            <div
              role="status"
              aria-live="polite"
              style={{ color: t.status.error.text, fontSize: "13px", marginTop: "10px" }}
            >
              {attendanceError}
            </div>
          )}
          {resendInvite.message && (
            <div
              role="status"
              aria-live="polite"
              style={{ color: t.textSecondary, fontSize: "13px", marginTop: "10px" }}
            >
              {resendInvite.message}
            </div>
          )}
        </div>
      )}
      <div
        style={{
          display: "flex",
          gap: "8px",
          overflowX: "auto",
          paddingBottom: "4px",
          marginBottom: "20px",
        }}
      >
        {chips.map(({ key, label, count }) => {
          const shown = count !== null && count !== 0 && count !== "0";
          return (
            <Chip
              key={key}
              theme={t}
              selected={filter === key}
              onClick={() => setFilter(key)}
              aria-label={shown ? `${label} ${spokenCount(count)}` : label}
            >
              {label}
              {shown && <span>{count}</span>}
            </Chip>
          );
        })}
      </div>

      {collapsedGroups.length > 0 && (
        <p style={{ color: t.textMuted, fontSize: "13px", marginBottom: "16px" }}>
          {translate("collapsedHint", {
            responses: new Intl.ListFormat(locale, { type: "disjunction" }).format(
              collapsedGroups.map(({ status }) => shared("guestStatuses." + status))
            ),
          })}
        </p>
      )}

      {nothingShown && (
        <div style={emptyStyle}>
          {translate(
            collapsedGroups.length > 0
              ? "chooseResponseAboveOpenItsGuest"
              : !isHost
                ? "noGuestsDisplayView"
                : filter === "INVITED"
                  ? "noPendingInvites"
                  : "noOneHereYet"
          )}
        </div>
      )}

      {displayedRsvps.map((r) => (
        <GuestRow
          key={r.id}
          rsvp={r}
          t={t}
          isHost={isHost}
          timezone={timezone}
          highlighted={highlightedId === r.id}
          removing={removingId === r.id}
          actions={
            isHost && (
              <>
                {checkInButton(r.id, r.checkIn)}
                {filter === "PENDING" ? (
                  <>
                    <Button
                      theme={t}
                      variant="primary"
                      size="sm"
                      onClick={() => handleApprove(r)}
                      disabled={isPending}
                    >
                      {translate("approve")}
                    </Button>
                    <Button
                      theme={t}
                      variant="destructive"
                      size="sm"
                      onClick={() => handleDecline(r.id)}
                      disabled={isPending}
                    >
                      {translate("decline")}
                    </Button>
                  </>
                ) : (
                  <EditRemoveActions
                    t={t}
                    slug={slug}
                    rsvpId={r.id}
                    removing={removingId === r.id}
                    onRemove={() => remove(r.id, translate("removeRsvpTitle"), deleteRsvpAsHost)}
                  />
                )}
              </>
            )
          }
        />
      ))}

      {displayedInvited.map((guest) => (
        <InvitedRow
          key={guest.id}
          guest={guest}
          t={t}
          timezone={timezone}
          highlighted={highlightedId === guest.id}
          removing={removingId === guest.id}
          actions={
            <>
              {guest.rsvpId && checkInButton(guest.rsvpId, guest.checkIn ?? null)}
              <Button
                theme={t}
                variant="secondary"
                size="sm"
                onClick={() => resendInvite.resend(guest)}
                disabled={resendInvite.pendingId === guest.id}
              >
                {translate(resendInvite.pendingId === guest.id ? "sending" : "resendInvite")}
              </Button>
              <EditRemoveActions
                t={t}
                slug={slug}
                rsvpId={guest.rsvpId}
                removing={removingId === guest.id}
                onRemove={() =>
                  guest.rsvpId
                    ? remove(guest.id, translate("removeGuestTitle"), deleteRsvpAsHost)
                    : remove(guest.id, translate("removeInvitationTitle"), deleteInvitationAsHost)
                }
              />
            </>
          }
        />
      ))}

      {shownGuestInvited.map((guest) => (
        <InvitedNameRow key={guest.id} name={guest.guestName} t={t} />
      ))}
    </>
  );
}
