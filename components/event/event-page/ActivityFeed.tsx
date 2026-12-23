"use client";

import { useState, useTransition, type Dispatch, type SetStateAction } from "react";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useTranslations, useLocale } from "next-intl";

import {
  Plus,
  Users,
  MessageSquare,
  Send,
  X,
  Pencil,
  Gift,
  Calendar,
  ShieldAlert,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  addComment,
  deleteActivityEvent,
  deleteComment,
  deleteEventUpdate,
} from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { timeAgo } from "./helpers";
import { pendingNoticeStyle } from "./styles";
import type { EventData, GuestRsvp, RenderAvatar, SessionUser, SetEvent } from "./types";
import { publicName } from "@/lib/public-name";
import { useOrganizerName } from "./organizer-name";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { UpdateComposer } from "./UpdateComposer";

const PAGE_SIZE = 10;

const ACTIVITY_ICONS: Record<string, { icon: LucideIcon; muted?: boolean }> = {
  rsvp_new: { icon: Users },
  rsvp_update: { icon: Users },
  event_date: { icon: Calendar },
  info_add: { icon: Plus },
  info_delete: { icon: X, muted: true },
  potluck_claim: { icon: Gift },
  potluck_unclaim: { icon: Gift, muted: true },
};

export function ActivityFeed({
  event,
  setEvent,
  renderAvatar,
  t,
  isHost,
  guestRsvp,
  sessionUser,
  voterNameDraft,
  setVoterNameDraft,
}: {
  event: EventData;
  setEvent: SetEvent;
  renderAvatar: RenderAvatar;
  t: ResolvedTheme;
  isHost: boolean;
  guestRsvp: GuestRsvp | null;
  sessionUser: SessionUser | null;
  /** The name an anonymous visitor types once and uses in every section. */
  voterNameDraft: string;
  setVoterNameDraft: Dispatch<SetStateAction<string>>;
}) {
  const translate = useTranslations("Ui.Event.ActivityFeed");
  const pageText = useTranslations("Ui.Event.EventPage");
  const common = useTranslations("Ui.Common");
  const organizerName = useOrganizerName(event);
  const locale = useLocale();
  const { confirm, dialog } = useConfirm(t);
  const { runWithCaptcha } = useCaptcha();
  const [isPending, startTransition] = useTransition();
  const [removing, startRemoving] = useTransition();
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  /** Why the last reply failed, shown under that comment's reply box. */
  const [replyError, setReplyError] = useState<{ parentId: string; message: string } | null>(null);
  const [feedPage, setFeedPage] = useState(1);

  // SEC-17 / participation gating, mirroring the server rules. A pending RSVP still
  // can't comment, but a logged-in user with NO RSVP may comment on a PUBLIC/UNLISTED
  // event (it's publicly viewable), and admins anywhere — only PRIVATE events require a
  // host/guest relationship. On info-only events, any viewer who cleared
  // resolveEventAccess (including password-unlocked PRIVATE) may comment.
  const rsvpEnabled = event.rsvpEnabled !== false;
  const canNotifyGuests =
    rsvpEnabled && (event.status === undefined || event.status === "PUBLISHED");
  const isAdmin = sessionUser?.role === "ADMIN";
  const isApprovedGuest = guestRsvp?.approved ?? false;
  const canViewerComment = rsvpEnabled
    ? !!sessionUser && !guestRsvp && !isHost && (isAdmin || event.visibility !== "PRIVATE")
    : !isHost;
  const canReply =
    isHost || Boolean(guestRsvp) || (!rsvpEnabled && event.commentsEnabled && canViewerComment);

  // Display name the current user authors content under, matching the value the
  // server derives (RSVP name for approved guests, user record otherwise).
  const guestName = guestRsvp?.guestName || "Guest";
  const selfAuthorName =
    isApprovedGuest && !isHost && !isAdmin
      ? guestName
      : publicName(sessionUser, isHost || isAdmin ? "Host" : guestName);
  const needsCommentName = !rsvpEnabled && !isHost && !sessionUser;
  const authorName = needsCommentName ? voterNameDraft.trim() : selfAuthorName;

  const submitComment = (text: string, parentId?: string) => {
    const body = text.trim();
    if (!body || !authorName) return;
    const fallback = pageText(parentId ? "failedAddReply" : "failedAddComment");
    const fail = (message: string) =>
      parentId ? setReplyError({ parentId, message }) : setCommentError(message);
    if (parentId) setReplyError(null);
    else setCommentError(null);

    startTransition(async () => {
      try {
        const result = await runWithCaptcha("comment", (token) =>
          addComment(
            {
              eventId: event.id,
              guestName: authorName,
              body,
              guestEditToken: guestRsvp?.editToken,
              parentId,
            },
            token
          )
        );
        if (!result.success) {
          fail(result.error || fallback);
          return;
        }
        const comment = { id: result.id!, guestName: authorName, body, createdAt: new Date() };
        if (parentId) {
          setReplyText("");
          setReplyingToId(null);
        } else {
          setCommentText("");
        }
        setEvent((e) => ({
          ...e,
          comments: parentId
            ? e.comments.map((c) =>
                c.id === parentId ? { ...c, replies: [...c.replies, comment] } : c
              )
            : [{ ...comment, replies: [] }, ...e.comments],
        }));
        setFeedPage(1);
      } catch (err) {
        fail(err instanceof Error ? err.message : fallback);
      }
    });
  };

  const removeComment = async (id: string) => {
    const result = await deleteComment(event.id, id);
    const removed = new Set(result.removedIds);
    setEvent((e) => ({
      ...e,
      comments: e.comments
        .filter((c) => !removed.has(c.id))
        .map((c) => ({ ...c, replies: c.replies.filter((r) => !removed.has(r.id)) })),
    }));
    if (replyingToId && removed.has(replyingToId)) {
      setReplyingToId(null);
      setReplyText("");
    }
  };

  const removeUpdate = (id: string) => {
    startTransition(async () => {
      await deleteEventUpdate(id);
      setEvent((e) => ({ ...e, updates: e.updates.filter((u) => u.id !== id) }));
    });
  };

  const removeActivityEvent = (id: string) => {
    setEvent((e) => ({ ...e, activityEvents: e.activityEvents.filter((a) => a.id !== id) }));
    deleteActivityEvent(id).catch((err) =>
      console.error(pageText("failedDeleteActivityEvent"), err)
    );
  };

  const feed = [
    ...event.updates.map((item) => ({ kind: "update" as const, item })),
    ...(event.commentsEnabled || isHost
      ? event.comments.map((item) => ({ kind: "comment" as const, item }))
      : []),
    ...event.activityEvents
      .filter((item) => item.type !== "comment_new")
      .map((item) => ({ kind: "activity" as const, item })),
  ].sort((a, b) => new Date(b.item.createdAt).getTime() - new Date(a.item.createdAt).getTime());
  const totalPages = Math.ceil(feed.length / PAGE_SIZE);
  const currentPage = Math.min(feedPage, Math.max(totalPages, 1));
  const displayedFeed = feed.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const timestamp = (createdAt: Date, marginLeft?: string) =>
    event.showTimestamps && (
      <span style={{ color: t.textMuted, fontSize: "11px", marginLeft }}>
        {timeAgo(createdAt, locale)}
      </span>
    );
  const removalControl = (id: string, name: string) =>
    isHost && (
      <>
        <Button
          theme={t}
          variant="icon"
          disabled={removing}
          aria-label={translate("removeCommentBy", { name })}
          onClick={async () => {
            if (
              !(await confirm({
                title: translate("removeCommentTitle"),
                message: translate("removeCommentMessage"),
                confirmLabel: common("remove"),
              }))
            )
              return;
            setRemovalError(null);
            startRemoving(async () => {
              try {
                await removeComment(id);
              } catch {
                setRemovalError(id);
              }
            });
          }}
        >
          <Trash2 size={16} aria-hidden="true" />
        </Button>
        {removalError === id && (
          <InlineAlert theme={t}>{translate("removeCommentFailed")}</InlineAlert>
        )}
      </>
    );

  return (
    <>
      {dialog}
      {/* ── Activity (updates + comments unified) ── */}
      {(event.commentsEnabled || event.updates.length > 0 || isHost) && (
        <EventCard theme={t}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "16px" }}>
            <MessageSquare size={16} style={{ color: t.accent }} />
            <span style={{ fontWeight: 700 }}>{translate("activity")}</span>
          </div>

          {/* Compose area — top of card */}
          {isHost && (
            <UpdateComposer
              eventId={event.id}
              canNotifyGuests={canNotifyGuests}
              t={t}
              onPosted={(update) => {
                setEvent((e) => ({ ...e, updates: [update, ...e.updates] }));
                setFeedPage(1);
              }}
            />
          )}
          {event.commentsEnabled && !isHost && (isApprovedGuest || canViewerComment) && (
            <div style={{ marginBottom: "16px" }}>
              {/* An admin browsing an event they have no relationship to may still act,
                  but is shown a notice that they are doing so without an RSVP. */}
              {isAdmin && !guestRsvp ? (
                <div
                  style={{
                    fontSize: "12px",
                    color: t.status.warning.text,
                    marginBottom: "6px",
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <ShieldAlert size={13} />
                  {translate("commentingAsAdminNotRsvpD")}
                </div>
              ) : needsCommentName ? (
                <Field
                  theme={t}
                  label={translate("yourNameToComment")}
                  style={{ marginBottom: "10px" }}
                >
                  <Input
                    theme={t}
                    value={voterNameDraft}
                    onChange={(e) => setVoterNameDraft(e.target.value)}
                    placeholder={translate("yourNameToComment")}
                  />
                </Field>
              ) : (
                <div style={{ fontSize: "12px", color: t.textMuted, marginBottom: "6px" }}>
                  {translate("commentingAs")}{" "}
                  <strong style={{ color: t.textSecondary }}>{selfAuthorName}</strong>
                </div>
              )}
              <div style={{ display: "flex", gap: "8px" }}>
                <Input
                  theme={t}
                  style={{ flex: 1, width: "auto" }}
                  aria-label={translate("leaveComment")}
                  placeholder={translate("leaveComment")}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && authorName) {
                      e.preventDefault();
                      submitComment(commentText);
                    }
                  }}
                />
                <Button
                  theme={t}
                  variant="primary"
                  onClick={() => submitComment(commentText)}
                  disabled={!commentText.trim() || isPending || !authorName}
                  aria-label={translate("leaveComment")}
                >
                  <Send size={16} aria-hidden="true" />
                </Button>
              </div>
              {commentError && (
                <InlineAlert theme={t} tone="error" style={{ marginTop: "8px", marginBottom: 0 }}>
                  {commentError}
                </InlineAlert>
              )}
            </div>
          )}
          {event.commentsEnabled && !isHost && guestRsvp && !isApprovedGuest && (
            <div style={pendingNoticeStyle(t)}>
              {translate("mustApprovedGuestCommentRsvpAwaiting")}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {displayedFeed.length === 0 ? (
              <p
                style={{
                  color: t.textMuted,
                  fontSize: "14px",
                  textAlign: "center",
                  padding: "12px 0",
                }}
              >
                {translate("noActivityYetFirst")}
              </p>
            ) : (
              <>
                {displayedFeed.map((entry) => {
                  if (entry.kind === "update") {
                    const { item } = entry;
                    return (
                      <div
                        key={`u-${item.id}`}
                        style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}
                      >
                        <div style={{ fontSize: "18px", flexShrink: 0, marginTop: "2px" }}>📣</div>
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            background: t.accentBg,
                            border: `1px solid ${t.accentBorder}`,
                            borderRadius: "14px",
                            padding: "10px 14px",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <span
                              style={{ fontWeight: 700, fontSize: "13px", color: t.accentText }}
                            >
                              {translate("update")} {organizerName}
                            </span>
                            {isHost && (
                              <Button
                                theme={t}
                                variant="icon"
                                size="sm"
                                onClick={() => removeUpdate(item.id)}
                                aria-label={common("remove")}
                                title={common("remove")}
                              >
                                <X size={14} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                          {timestamp(item.createdAt)}
                          <p
                            style={{
                              color: t.textSecondary,
                              fontSize: "14px",
                              margin: "4px 0 0",
                              whiteSpace: "pre-wrap",
                              lineHeight: 1.6,
                            }}
                          >
                            {item.body}
                          </p>
                        </div>
                      </div>
                    );
                  }
                  if (entry.kind === "activity") {
                    const { item } = entry;
                    const { icon: Icon, muted } = ACTIVITY_ICONS[item.type] ?? { icon: Pencil };
                    const [mainDetail, ...commentLines] = item.detail.split("\n");
                    const rsvpComment = commentLines.join("\n").trim();
                    return (
                      <div
                        key={`a-${item.id}`}
                        style={{
                          display: "flex",
                          gap: "10px",
                          alignItems: "flex-start",
                          padding: "6px 0",
                        }}
                      >
                        <div
                          style={{
                            width: "28px",
                            height: "28px",
                            borderRadius: "50%",
                            background:
                              item.type.startsWith("rsvp") || item.type === "potluck_claim"
                                ? t.accentBg
                                : t.pillBg,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                            marginTop: rsvpComment ? "2px" : 0,
                          }}
                        >
                          <Icon size={14} style={{ color: muted ? t.textMuted : t.accent }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div>
                            <span style={{ fontSize: "13px", color: t.textSecondary }}>
                              {item.actorName && (
                                <strong style={{ fontWeight: 700, color: t.textPrimary }}>
                                  {item.actorName}{" "}
                                </strong>
                              )}
                              {mainDetail}
                            </span>
                            {timestamp(item.createdAt, "8px")}
                          </div>
                          {rsvpComment && (
                            <div
                              style={{
                                marginTop: "6px",
                                borderLeft: `3px solid ${t.cardBorder}`,
                                paddingLeft: "10px",
                                color: t.textMuted,
                                fontSize: "13px",
                                fontStyle: "italic",
                                lineHeight: 1.5,
                              }}
                            >
                              {rsvpComment}
                            </div>
                          )}
                        </div>
                        {isHost && (
                          <Button
                            theme={t}
                            variant="icon"
                            size="sm"
                            onClick={() => removeActivityEvent(item.id)}
                            aria-label={translate("hideActivity")}
                            title={translate("hideActivity")}
                          >
                            <X size={14} aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    );
                  }
                  const { item } = entry;
                  return (
                    <div key={`c-${item.id}`} style={{ display: "flex", gap: "10px" }}>
                      {renderAvatar(item.guestName, item.rsvpId, {
                        width: "36px",
                        height: "36px",
                        minWidth: "36px",
                      })}
                      <div
                        style={{
                          flex: 1,
                          background: t.inputBg,
                          borderRadius: "14px",
                          padding: "10px 14px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <span style={{ fontWeight: 700, fontSize: "13px" }}>
                            {item.guestName}
                          </span>
                          {removalControl(item.id, item.guestName)}
                        </div>
                        {timestamp(item.createdAt, "8px")}
                        <p
                          style={{
                            color: t.textSecondary,
                            fontSize: "14px",
                            margin: "4px 0 0",
                          }}
                        >
                          {item.body}
                        </p>
                        {canReply && (
                          <div style={{ marginTop: "6px", fontSize: "13px" }}>
                            <Button
                              theme={t}
                              variant="link"
                              style={{
                                display: "inline-flex",
                                minHeight: "40px",
                                alignItems: "center",
                              }}
                              aria-expanded={replyingToId === item.id}
                              onClick={() => {
                                setReplyingToId(replyingToId === item.id ? null : item.id);
                                setReplyText("");
                              }}
                            >
                              {translate("reply")}
                            </Button>
                          </div>
                        )}
                        {item.replies.length > 0 && (
                          <div
                            style={{
                              marginTop: "8px",
                              display: "flex",
                              flexDirection: "column",
                              gap: "6px",
                            }}
                          >
                            {item.replies.map((r) => (
                              <div key={r.id} style={{ display: "flex", gap: "8px" }}>
                                {renderAvatar(r.guestName, r.rsvpId, {
                                  width: "26px",
                                  height: "26px",
                                  fontSize: "11px",
                                  minWidth: "26px",
                                })}
                                <div
                                  style={{
                                    flex: 1,
                                    background: t.inputBg,
                                    borderRadius: "10px",
                                    padding: "6px 10px",
                                  }}
                                >
                                  <div
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      alignItems: "center",
                                      gap: 8,
                                    }}
                                  >
                                    <span style={{ fontWeight: 700, fontSize: "12px" }}>
                                      {r.guestName}
                                    </span>
                                    {removalControl(r.id, r.guestName)}
                                  </div>
                                  {timestamp(r.createdAt, "6px")}
                                  <p
                                    style={{
                                      fontSize: "13px",
                                      margin: "2px 0 0",
                                      color: t.textSecondary,
                                    }}
                                  >
                                    {r.body}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {replyingToId === item.id && (
                          <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
                            <Input
                              theme={t}
                              type="text"
                              aria-label={translate("writeReply")}
                              placeholder={translate("writeReply")}
                              value={replyText}
                              onChange={(e) => setReplyText(e.target.value)}
                              style={{ flex: 1, width: "auto" }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !isPending)
                                  submitComment(replyText, item.id);
                              }}
                            />
                            <Button
                              theme={t}
                              variant="primary"
                              onClick={() => submitComment(replyText, item.id)}
                              disabled={!replyText.trim() || isPending || !authorName}
                              aria-label={translate("reply")}
                            >
                              <Send size={14} aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                        {replyingToId === item.id && replyError?.parentId === item.id && (
                          <InlineAlert theme={t} style={{ margin: "8px 0 0" }}>
                            {replyError.message}
                          </InlineAlert>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* Pagination Controls */}
                {totalPages > 1 && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginTop: "16px",
                      paddingTop: "12px",
                      borderTop: `1px solid ${t.cardBorder || "rgba(255,255,255,0.1)"}`,
                    }}
                  >
                    <Button
                      theme={t}
                      variant="secondary"
                      size="sm"
                      onClick={() => setFeedPage((prev) => Math.max(prev - 1, 1))}
                      disabled={currentPage === 1}
                    >
                      {translate("prev")}
                    </Button>
                    <span style={{ color: t.textSecondary, fontSize: "12px" }}>
                      {translate("pagination", { page: currentPage, total: totalPages })}
                    </span>
                    <Button
                      theme={t}
                      variant="secondary"
                      size="sm"
                      onClick={() => setFeedPage((prev) => Math.min(prev + 1, totalPages))}
                      disabled={currentPage === totalPages}
                    >
                      {translate("next")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </EventCard>
      )}
    </>
  );
}
