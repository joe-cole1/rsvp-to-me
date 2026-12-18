"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Settings, UtensilsCrossed, X } from "lucide-react";
import { claimPotluckItem, unclaimPotluckItem } from "@/app/actions/event";
import { withActivity } from "./helpers";
import { pendingNoticeStyle } from "./styles";
import type { EventData, GuestRsvp, SetEvent } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { Button, buttonProps } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";

export function PotluckSection({
  event,
  setEvent,
  t,
  isHost,
  guestRsvp,
  rsvpOpen,
}: {
  event: EventData;
  setEvent: SetEvent;
  t: ResolvedTheme;
  isHost: boolean;
  guestRsvp: GuestRsvp | null;
  rsvpOpen: boolean;
}) {
  const translate = useTranslations("Ui.Event.PotluckSection");
  const [claiming, setClaiming] = useState<{
    itemId: string;
    name: string;
    quantity: number;
  } | null>(null);
  // SEC-17, mirroring the server rules: polls and potluck need an APPROVED RSVP
  // (host/co-host/admin excepted).
  const isPendingGuest = !!guestRsvp && !guestRsvp.approved;
  const canClaim =
    !isHost && !isPendingGuest && !!guestRsvp?.responded && guestRsvp.status === "GOING";
  const rsvpHref = `/e/${event.slug}/rsvp?${guestRsvp?.editToken ? `token=${encodeURIComponent(guestRsvp.editToken)}&` : ""}status=GOING&return=potluck`;

  const submitClaim = async () => {
    const name = claiming?.name.trim();
    if (!claiming || !name) return;
    const { itemId, quantity } = claiming;
    const result = await claimPotluckItem(itemId, name, quantity, guestRsvp?.editToken);
    if (!result.success || !result.claim) return;
    const claim = { ...result.claim, isMine: true, createdAt: new Date(result.claim.createdAt) };
    setEvent((e) =>
      withActivity(
        {
          ...e,
          potluckItems: e.potluckItems.map((i) =>
            i.id === itemId ? { ...i, claims: [...i.claims, claim] } : i
          ),
        },
        result.activityEvent
      )
    );
    setClaiming(null);
  };

  const releaseClaim = async (itemId: string, claimId: string) => {
    const result = await unclaimPotluckItem(itemId, claimId, guestRsvp?.editToken);
    if (!result.success) return;
    setEvent((e) =>
      withActivity(
        {
          ...e,
          potluckItems: e.potluckItems.map((i) =>
            i.id === itemId ? { ...i, claims: i.claims.filter((c) => c.id !== claimId) } : i
          ),
        },
        result.activityEvent
      )
    );
  };

  return (
    <>
      {/* ── Potluck ── */}
      {event.potluckItems && event.potluckItems.length > 0 && (
        <EventCard id="potluck" theme={t}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "6px",
              marginBottom: "14px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <UtensilsCrossed size={16} style={{ color: t.accent }} />
              <span style={{ fontWeight: 700 }}>{translate("whatBring")}</span>
            </div>
            {isHost && (
              <a
                href={`/e/${event.slug}/settings?section=potluck`}
                style={{ color: t.textMuted, display: "flex", alignItems: "center" }}
              >
                <Settings size={13} />
              </a>
            )}
          </div>
          {isPendingGuest ? (
            <div style={pendingNoticeStyle(t)}>{translate("mustApprovedGuestClaimItemsRsvp")}</div>
          ) : (
            !isHost &&
            !canClaim && (
              <div
                style={{
                  background: t.inputBg,
                  border: `1px solid ${t.cardBorder}`,
                  borderRadius: "10px",
                  padding: "10px 12px",
                  marginBottom: "12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: "13px", color: t.textSecondary }}>
                  {translate("rsvpGoingClaimNotice")}
                </span>
                {rsvpOpen && (
                  <a href={rsvpHref} {...buttonProps(t, { variant: "secondary", size: "sm" })}>
                    {guestRsvp && guestRsvp.status !== "INVITED"
                      ? translate("switchToGoingToClaim")
                      : translate("rsvpGoingToClaim")}
                  </a>
                )}
              </div>
            )
          )}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              marginBottom: event.potluckItems.length > 0 ? "12px" : 0,
            }}
          >
            {event.potluckItems.map((item) => {
              const totalClaimed = item.claims.reduce((sum, c) => sum + c.quantity, 0);
              const remaining = Math.max(0, item.quantity - totalClaimed);
              const visibleClaims = item.claims.filter((c) => Boolean(c.guestName));
              return (
                <div
                  key={item.id}
                  style={{
                    borderBottom: `1px solid ${t.cardBorder}`,
                    paddingBottom: "10px",
                    marginBottom: "4px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "10px",
                    }}
                  >
                    <div>
                      <span style={{ fontSize: "14px", fontWeight: 600, color: t.textPrimary }}>
                        {item.label}
                      </span>
                      <span style={{ fontSize: "12px", color: t.textMuted, marginLeft: "6px" }}>
                        {translate("need")} {item.quantity}
                        {totalClaimed > 0 && translate("remainingQuantity", { count: remaining })})
                      </span>
                    </div>
                    {canClaim && remaining > 0 && claiming?.itemId !== item.id && (
                      <Button
                        theme={t}
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setClaiming({ itemId: item.id, name: guestRsvp.guestName, quantity: 1 })
                        }
                        style={{ flexShrink: 0 }}
                      >
                        {translate("iLlBring")}
                      </Button>
                    )}
                  </div>

                  {/* Claims list */}
                  {visibleClaims.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                        paddingLeft: "12px",
                        marginTop: "6px",
                      }}
                    >
                      {visibleClaims.map((claim) => {
                        const canUnclaim = isHost || claim.isMine;
                        return (
                          <div
                            key={claim.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              fontSize: "12.5px",
                              color: t.textSecondary,
                            }}
                          >
                            <span style={{ color: t.accentText }}>✓</span>
                            <span>
                              {claim.guestName}{" "}
                              <span style={{ color: t.textMuted }}>
                                {translate("bringingQuantity", { count: claim.quantity })}
                              </span>
                            </span>
                            {canUnclaim && (
                              <Button
                                theme={t}
                                variant="icon"
                                size="sm"
                                onClick={() => releaseClaim(item.id, claim.id)}
                                aria-label={`${translate("removeClaim")}: ${claim.guestName}`}
                                title={translate("removeClaim")}
                              >
                                <X size={14} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {canClaim && claiming?.itemId === item.id && (
                    <div
                      style={{
                        display: "flex",
                        gap: "6px",
                        marginTop: "8px",
                        paddingLeft: "12px",
                      }}
                    >
                      <Input
                        theme={t}
                        style={{ flex: 1, width: "auto" }}
                        aria-label={translate("name")}
                        placeholder={translate("name")}
                        value={claiming.name}
                        onChange={(e) => setClaiming({ ...claiming, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") submitClaim();
                        }}
                        autoFocus
                      />
                      <Input
                        theme={t}
                        type="number"
                        min="1"
                        max={remaining}
                        aria-label={translate("qty")}
                        style={{ width: "72px", textAlign: "center", padding: "10px 6px" }}
                        value={claiming.quantity}
                        onChange={(e) =>
                          setClaiming({
                            ...claiming,
                            quantity: Math.min(
                              remaining,
                              Math.max(1, parseInt(e.target.value) || 1)
                            ),
                          })
                        }
                        placeholder={translate("qty")}
                      />
                      <Button
                        theme={t}
                        variant="primary"
                        onClick={submitClaim}
                        disabled={!claiming.name.trim()}
                      >
                        {translate("claim")}
                      </Button>
                      <Button theme={t} variant="secondary" onClick={() => setClaiming(null)}>
                        {translate("cancel")}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </EventCard>
      )}
    </>
  );
}
