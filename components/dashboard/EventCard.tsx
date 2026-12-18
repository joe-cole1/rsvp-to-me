"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Clock, MessageSquare, MoreHorizontal } from "lucide-react";
import type { DashboardEvent, DashboardInvite } from "@/app/actions/event";
import { Button, hoverWash } from "@/components/ui/Button";
import Image from "@/components/ui/UploadedImage";
import { formatEventCardDate } from "@/lib/event-date";
import { APP_SHELL, APP_SHELL_THEME as T, PHOTO_OVERLAY } from "@/lib/theme";

/** An event the user hosts or is invited to; the RSVP fields are set on invites only. */
export type DashboardItem = DashboardEvent &
  Partial<Pick<DashboardInvite, "userRsvpStatus" | "userRsvpEditToken">> & { isInvite: boolean };

export function EventCard({
  item,
  menuOpen,
  onMenuOpenChange,
}: {
  item: DashboardItem;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
}) {
  const tr = useTranslations("Ui.Dashboard");
  const locale = useLocale();

  // Close the menu on a click outside it.
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onMenuOpenChange(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [menuOpen, onMenuOpenChange]);

  const coverUrl = item.theme?.coverImageUrl;
  const isInvite = item.isInvite;
  // A placeholder uses the event's own gradient, like avatarGradient on event pages.
  const placeholderBg = item.theme
    ? `linear-gradient(135deg, ${item.theme.gradientFrom}, ${item.theme.gradientTo})`
    : T.avatarGradient;

  // Status badge: photo-overlay glass with white text; a dot in the status color.
  let overlayText = "";
  let overlayDot: string | null = null;

  if (!isInvite) {
    overlayText = item.isCohost ? tr("cohostBadge") : tr("hostingBadge");
  } else {
    if (item.userRsvpStatus === "GOING") {
      overlayText = tr("goingBadge");
      overlayDot = T.status.success.text;
    } else if (item.userRsvpStatus === "MAYBE") {
      overlayText = tr("maybeBadge");
      overlayDot = T.status.warning.text;
    } else if (item.userRsvpStatus === "NO") {
      overlayText = tr("declinedBadge");
      overlayDot = T.status.error.text;
    }
  }

  const photoLabel: React.CSSProperties = {
    position: "absolute",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    background: PHOTO_OVERLAY.background,
    border: `1px solid ${PHOTO_OVERLAY.border}`,
    backdropFilter: "blur(8px)",
    color: PHOTO_OVERLAY.text,
    fontSize: "12px",
    fontWeight: 700,
    padding: "4px 10px",
    borderRadius: "99px",
    zIndex: 2,
    pointerEvents: "none", // click passes through to the Link
  };

  const hostName =
    item.hostDisplayName ||
    item.host?.name ||
    item.host?.email?.split("@")[0] ||
    tr("hostFallback");

  return (
    <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
      {/* 1. Cover Photo Area */}
      <div
        style={{
          position: "relative",
          width: "100%",
          paddingBottom: "75%", // 4:3 Aspect ratio
          borderRadius: "16px",
          overflow: "hidden",
          background: coverUrl ? "transparent" : placeholderBg,
        }}
      >
        {/* Clickable cover. The title link below is the named, focusable one, so this
            duplicate stays out of the tab order and the accessibility tree. */}
        <Link
          href={`/e/${item.slug}`}
          tabIndex={-1}
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: "100%",
            zIndex: 1,
            display: "block",
          }}
        >
          {/* Actual Cover image */}
          {coverUrl && (
            <Image
              src={coverUrl}
              alt={item.title}
              fill
              sizes="(max-width: 600px) calc(100vw - 32px), (max-width: 1000px) 50vw, 33vw"
              style={{
                objectFit: "cover",
              }}
            />
          )}

          {/* Fallback pattern if no cover url */}
          {!coverUrl && (
            <div
              style={{
                width: "100%",
                height: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "48px",
                opacity: 0.85,
              }}
            >
              🎉
            </div>
          )}
        </Link>

        {/* Date Overlay (Top-Left) */}
        <div
          style={{
            ...photoLabel,
            top: "12px",
            left: "12px",
            maxWidth: "calc(100% - 68px)",
            boxSizing: "border-box",
          }}
        >
          {formatEventCardDate(item.startAt, item.timezone, locale)}
        </div>

        {/* Dots Menu Button (Top-Right) */}
        <div style={{ position: "absolute", top: "12px", right: "12px", zIndex: 3 }}>
          <Button
            theme={T}
            variant="overlay"
            size="sm"
            aria-label={tr("eventMenu", { title: item.title })}
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation(); // prevent navigating to event page
              onMenuOpenChange(!menuOpen);
            }}
            style={{ width: "32px", padding: 0 }}
          >
            <MoreHorizontal size={16} strokeWidth={2.5} aria-hidden="true" />
          </Button>

          {/* Dropdown Menu */}
          {menuOpen && (
            <div
              ref={menuRef}
              style={{
                position: "absolute",
                top: "34px",
                right: 0,
                background: APP_SHELL.chromeSurface,
                border: `1px solid ${T.cardBorder}`,
                borderRadius: "10px",
                padding: "6px",
                minWidth: "140px",
                boxShadow: APP_SHELL.chromeShadow,
                zIndex: 50,
                display: "flex",
                flexDirection: "column",
                gap: "2px",
              }}
            >
              {!isInvite ? (
                <>
                  <DropdownLink href={`/e/${item.slug}`}>{tr("viewPage")}</DropdownLink>
                  {item.rsvpEnabled !== false && (
                    <DropdownLink href={`/e/${item.slug}/guests`}>{tr("guestsList")}</DropdownLink>
                  )}
                  <DropdownLink href={`/e/${item.slug}/settings`}>{tr("settings")}</DropdownLink>
                </>
              ) : (
                <>
                  <DropdownLink href={`/e/${item.slug}`}>{tr("viewInvite")}</DropdownLink>
                  {item.userRsvpEditToken && (
                    <DropdownLink href={`/e/${item.slug}/rsvp?token=${item.userRsvpEditToken}`}>
                      {tr("editRsvp")}
                    </DropdownLink>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Status Overlay Badge (Bottom-Right) */}
        {overlayText && (
          <div style={{ ...photoLabel, bottom: "12px", right: "12px" }}>
            {overlayDot && (
              <span
                aria-hidden="true"
                style={{
                  width: "8px",
                  height: "8px",
                  borderRadius: "50%",
                  background: overlayDot,
                  flexShrink: 0,
                }}
              />
            )}
            {overlayText}
          </div>
        )}
      </div>

      {/* 2. Text Details below photo */}
      <div style={{ marginTop: "12px", padding: "0 2px" }}>
        {/* Title */}
        <Link
          href={`/e/${item.slug}`}
          className="rsvp-control rsvp-link"
          style={
            {
              "--rsvp-focus": T.accent,
              fontSize: "15px",
              fontWeight: 800,
              color: T.textPrimary,
              textDecoration: "none",
              borderRadius: "4px",
              display: "-webkit-box",
              WebkitLineClamp: 1,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            } as React.CSSProperties
          }
        >
          {item.title}
        </Link>

        {/* Hosted By & Avatars */}
        <div style={{ display: "flex", alignItems: "center", marginTop: "4px", gap: "6px" }}>
          <span style={{ color: T.textSecondary, fontSize: "12px" }}>{tr("hostedBy")}</span>
          <div style={{ display: "flex", alignItems: "center" }}>
            {/* Host avatar */}
            <AvatarBubble name={hostName} avatarUrl={item.host?.avatarUrl} />
            {/* Co-hosts avatars */}
            {item.coHosts &&
              item.coHosts.map((ch) => (
                <AvatarBubble
                  key={ch.id}
                  name={ch.name || ch.email?.split("@")[0] || tr("cohostFallback")}
                  avatarUrl={ch.avatarUrl}
                  isSibling
                />
              ))}
          </div>
        </div>

        {/* Comment count and Stats subtext */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            marginTop: "6px",
            color: T.textMuted,
            fontSize: "12px",
          }}
        >
          <span>
            {item.rsvpEnabled === false
              ? tr("infoOnly")
              : tr("goingMessage", { value0: item.going })}
          </span>
          {item.commentCount > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: "3px" }}>
              <span aria-hidden="true">·</span>
              <MessageSquare size={12} aria-hidden="true" />
              <span>{item.commentCount}</span>
            </div>
          )}
          {item.rsvpEnabled !== false &&
            item.rsvpDeadline &&
            (() => {
              const deadline = new Date(item.rsvpDeadline);
              const now = new Date();
              const hasPassed = deadline < now;
              const formatted = deadline.toLocaleDateString(locale, {
                month: "short",
                day: "numeric",
              });
              return (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "3px",
                    color: hasPassed ? T.status.error.text : T.textMuted,
                    fontWeight: hasPassed ? 700 : 500,
                  }}
                >
                  <span aria-hidden="true">·</span>
                  <Clock size={12} aria-hidden="true" />
                  <span>{hasPassed ? tr("rsvpsClosed") : tr("rsvpsBy", { date: formatted })}</span>
                </div>
              );
            })()}
        </div>
      </div>
    </div>
  );
}

function DropdownLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rsvp-control rsvp-press"
      style={
        {
          "--rsvp-focus": T.accent,
          "--rsvp-hover": hoverWash(true),
          display: "block",
          padding: "10px 12px",
          color: T.textPrimary,
          fontSize: "13px",
          fontWeight: 600,
          textDecoration: "none",
          borderRadius: "6px",
        } as React.CSSProperties
      }
    >
      {children}
    </Link>
  );
}

function AvatarBubble({
  name,
  avatarUrl,
  isSibling,
}: {
  name: string;
  avatarUrl: string | null | undefined;
  isSibling?: boolean;
}) {
  const initial = name ? name.charAt(0).toUpperCase() : "?";
  return (
    <div
      title={name}
      style={{
        width: "24px",
        height: "24px",
        borderRadius: "50%",
        background: avatarUrl ? "transparent" : T.avatarGradient,
        // The ring separates overlapping avatars against the dark shell.
        border: `2px solid ${APP_SHELL.chromeSurface}`,
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "12px",
        fontWeight: 800,
        color: T.accentFg,
        marginLeft: isSibling ? "-6px" : "0",
        overflow: "hidden",
        position: "relative",
        flexShrink: 0,
      }}
    >
      {avatarUrl ? (
        <Image src={avatarUrl} alt={name} fill sizes="24px" style={{ objectFit: "cover" }} />
      ) : (
        initial
      )}
    </div>
  );
}
