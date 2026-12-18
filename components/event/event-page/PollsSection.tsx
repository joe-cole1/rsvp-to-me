"use client";

import { useState, useTransition, type Dispatch, type SetStateAction } from "react";
import { useTranslations } from "next-intl";

import { BarChart3, Settings } from "lucide-react";
import { addPollOption, castVote } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { pendingNoticeStyle } from "./styles";
import type { EventData, GuestRsvp, SetEvent } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { Button, buttonProps } from "@/components/ui/Button";
import { Check, Field, Input } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";

export function PollsSection({
  event,
  setEvent,
  t,
  isHost,
  guestRsvp,
  sessionName,
  voterNameDraft,
  setVoterNameDraft,
  rsvpOpen,
}: {
  event: EventData;
  setEvent: SetEvent;
  t: ResolvedTheme;
  isHost: boolean;
  guestRsvp: GuestRsvp | null;
  sessionName: string | null | undefined;
  /** The name an anonymous visitor types once and uses in every section. */
  voterNameDraft: string;
  setVoterNameDraft: Dispatch<SetStateAction<string>>;
  rsvpOpen: boolean;
}) {
  const translate = useTranslations("Ui.Event.PollsSection");
  const pageText = useTranslations("Ui.Event.EventPage");
  const { runWithCaptcha } = useCaptcha();
  const [isPending, startTransition] = useTransition();
  const [pollError, setPollError] = useState<string | null>(null);
  const [newOptionTexts, setNewOptionTexts] = useState<Record<string, string>>({});

  const eventCollectsRsvps = event.rsvpEnabled !== false;
  const rsvpDone = guestRsvp?.responded ?? false;
  // SEC-17, mirroring the server rules: polls and potluck need an APPROVED RSVP
  // (host/co-host/admin excepted).
  const isPendingGuest = !!guestRsvp && !guestRsvp.approved;
  const isRsvpEligible =
    isHost ||
    (rsvpDone &&
      !isPendingGuest &&
      (guestRsvp?.status === "GOING" || guestRsvp?.status === "MAYBE"));
  const hasKnownName = isHost || rsvpDone || Boolean(sessionName?.trim());
  const hasUnlockedOpenPoll = event.polls.some(
    (p) => (!eventCollectsRsvps || p.requireRsvp === false) && !p.locked
  );
  const showVoterNameInput = hasUnlockedOpenPoll && !hasKnownName && !isPendingGuest;
  const guestVoterName = rsvpDone
    ? (guestRsvp?.guestName ?? "")
    : sessionName?.trim() || voterNameDraft.trim();

  const handleVote = async (pollId: string, pollOptionId: string, isVoted: boolean) => {
    const targetPoll = event.polls.find((p) => p.id === pollId);
    const voter = isHost ? sessionName || "Host" : guestVoterName;
    if (isVoted && !voter) {
      setPollError(pageText("failedCastVote"));
      return;
    }
    if (!isVoted && !voter && targetPoll?.requireRsvp !== false) return;

    setPollError(null);
    const previousPolls = event.polls;
    const optimisticVoterName = voter || "Guest";

    // Optimistic Update
    setEvent((e) => ({
      ...e,
      polls: e.polls.map((p) => {
        if (p.id !== pollId) return p;
        return {
          ...p,
          options: p.options.map((opt) => {
            const isTarget = opt.id === pollOptionId;
            if (isTarget && isVoted) {
              if (opt.votes.some((v) => v.isMine)) return opt;
              const vote = {
                id: `temp-vote-${Date.now()}`,
                voterName: optimisticVoterName,
                isMine: true,
                createdAt: new Date(),
              };
              return { ...opt, votes: [...opt.votes, vote] };
            }
            // Withdrawing a vote clears it; so does voting elsewhere in a single-choice poll.
            return isTarget || (isVoted && !p.multiChoice)
              ? { ...opt, votes: opt.votes.filter((v) => !v.isMine) }
              : opt;
          }),
        };
      }),
    }));

    try {
      const isOpenPoll = !eventCollectsRsvps || targetPoll?.requireRsvp === false;
      if (isOpenPoll && !isHost && !rsvpDone) {
        await runWithCaptcha("poll_vote", (captchaToken) =>
          castVote(
            pollId,
            pollOptionId,
            optimisticVoterName,
            isVoted,
            guestRsvp?.editToken,
            captchaToken
          )
        );
      } else {
        await castVote(pollId, pollOptionId, voter, isVoted, guestRsvp?.editToken);
      }
    } catch (err) {
      console.error(pageText("failedCastVote"), err);
      setEvent((e) => ({ ...e, polls: previousPolls }));
      setPollError(err instanceof Error ? err.message : pageText("failedCastVote"));
    }
  };

  const handleAddPollOption = (pollId: string) => {
    const text = newOptionTexts[pollId]?.trim();
    const voter = isHost ? "Host" : guestVoterName;
    if (!text || !voter) return;

    setPollError(null);

    startTransition(async () => {
      try {
        const result = await runWithCaptcha("poll_option", (token) =>
          addPollOption(pollId, text, voter, guestRsvp?.editToken, token)
        );
        if (!result.success) return;
        const option = {
          id: result.id!,
          text,
          creatorName: isHost ? null : voter,
          createdAt: new Date(),
          votes: [],
        };
        setEvent((e) => ({
          ...e,
          polls: e.polls.map((p) =>
            p.id === pollId ? { ...p, options: [...p.options, option] } : p
          ),
        }));
        setNewOptionTexts((prev) => ({ ...prev, [pollId]: "" }));
      } catch (err) {
        console.error(pageText("failedAddOption"), err);
        setPollError(err instanceof Error ? err.message : pageText("failedAddOption"));
      }
    });
  };

  return (
    <>
      {/* ── Polls Section ── */}
      {event.polls.length > 0 && (
        <EventCard id="polls" theme={t}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "16px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <BarChart3 size={16} style={{ color: t.accent }} />
              <span style={{ fontWeight: 700 }}>{translate("polls")}</span>
            </div>
            {isHost && (
              <a
                href={`/e/${event.slug}/settings?section=polls`}
                style={{ color: t.textMuted, display: "flex", alignItems: "center" }}
              >
                <Settings size={13} />
              </a>
            )}
          </div>

          {isPendingGuest && (
            <div style={pendingNoticeStyle(t)}>
              {translate("mustApprovedGuestVoteRsvpAwaiting")}
            </div>
          )}

          {showVoterNameInput && (
            <Field theme={t} label={translate("yourNameToVote")} style={{ marginBottom: "14px" }}>
              <Input
                theme={t}
                value={voterNameDraft}
                onChange={(e) => setVoterNameDraft(e.target.value)}
                placeholder={translate("yourNameToVote")}
              />
            </Field>
          )}

          {pollError && (
            <div style={{ marginBottom: "12px" }}>
              <InlineAlert theme={t} tone="error" style={{ marginBottom: 0 }}>
                {pollError}
              </InlineAlert>
            </div>
          )}

          {/* Polls List */}
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            {event.polls.map((poll) => {
              const totalVotes = poll.options.reduce((sum, o) => sum + o.votes.length, 0);
              const requiresRsvp = eventCollectsRsvps && poll.requireRsvp !== false;
              const isEligibleToVote = requiresRsvp
                ? isRsvpEligible
                : !isPendingGuest && (hasKnownName || Boolean(voterNameDraft.trim()));
              const canVote = isEligibleToVote && !poll.locked && !isPending;
              const shouldShowVoters = !poll.hideVoters || isHost;

              return (
                <div
                  key={poll.id}
                  style={{
                    borderBottom: event.polls.length > 1 ? `1px solid ${t.cardBorder}` : "none",
                    paddingBottom: event.polls.length > 1 ? "16px" : 0,
                    position: "relative" as const,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: "8px",
                      marginBottom: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: "15px", color: t.textPrimary }}>
                        {poll.question}
                      </div>
                      {eventCollectsRsvps && !requiresRsvp && (
                        <span
                          style={{
                            background: t.pillBg,
                            border: `1px solid ${t.pillBorder}`,
                            color: t.textSecondary,
                            fontSize: "11px",
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: "999px",
                          }}
                        >
                          {translate("openPollBadge")}
                        </span>
                      )}
                      {poll.locked && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 6px",
                            borderRadius: "99px",
                            background: t.status.error.bg,
                            color: t.status.error.text,
                          }}
                        >
                          {translate("locked")}
                        </span>
                      )}
                      {poll.hideVoters && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 6px",
                            borderRadius: "99px",
                            background: t.pillBg,
                            border: `1px solid ${t.pillBorder}`,
                            color: t.textSecondary,
                          }}
                        >
                          {translate("anonymous")}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ fontSize: "11px", color: t.textMuted, marginBottom: "12px" }}>
                    {poll.multiChoice ? translate("selectMultiple") : translate("selectOne")}
                    {poll.allowGuestsToAdd && translate("guestsCanSuggestOptions")}
                  </div>

                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                      marginBottom: "12px",
                    }}
                  >
                    {poll.options.map((opt) => {
                      const optVotesCount = opt.votes.length;
                      const percent =
                        totalVotes > 0 ? Math.round((optVotesCount / totalVotes) * 100) : 0;
                      const isVoted = opt.votes.some((v) => v.isMine);

                      return (
                        <div
                          key={opt.id}
                          style={{
                            position: "relative" as const,
                            borderRadius: t.btnRadius,
                            border: `1px solid ${isVoted ? t.accent : "rgba(255, 255, 255, 0.06)"}`,
                            overflow: "hidden" as const,
                            background: "rgba(255, 255, 255, 0.02)",
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "center",
                            padding: "10px 14px",
                            transition: "border-color 0.2s ease",
                          }}
                        >
                          {/* Accent colored progress bar fill */}
                          <div
                            style={{
                              position: "absolute" as const,
                              top: 0,
                              left: 0,
                              bottom: 0,
                              width: `${percent}%`,
                              background: t.accent,
                              opacity: 0.1,
                              zIndex: 0,
                              pointerEvents: "none" as const,
                              transition: "width 0.4s cubic-bezier(0.4, 0, 0.2, 1)",
                            }}
                          />

                          <div
                            style={{
                              position: "relative" as const,
                              zIndex: 1,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                            }}
                          >
                            <label
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                                cursor: canVote ? "pointer" : "default",
                                flex: 1,
                                fontSize: "13.5px",
                                fontWeight: isVoted ? 600 : 500,
                                color: isVoted ? t.textPrimary : t.textSecondary,
                              }}
                            >
                              <Check
                                theme={t}
                                type={poll.multiChoice ? "checkbox" : "radio"}
                                name={`poll-${poll.id}`}
                                checked={isVoted}
                                disabled={!canVote}
                                onChange={(e) => handleVote(poll.id, opt.id, e.target.checked)}
                              />
                              <span>{opt.text}</span>
                              {opt.creatorName && (
                                <span
                                  style={{
                                    fontSize: "11px",
                                    color: t.textMuted,
                                    fontStyle: "italic",
                                  }}
                                >
                                  {translate("by")} {opt.creatorName})
                                </span>
                              )}
                            </label>

                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                                zIndex: 2,
                              }}
                            >
                              <span
                                style={{
                                  fontSize: "12px",
                                  fontWeight: 700,
                                  color: isVoted ? t.accent : t.textSecondary,
                                }}
                              >
                                {percent}% ({optVotesCount})
                              </span>
                            </div>
                          </div>

                          {/* Show voters names */}
                          {optVotesCount > 0 && (
                            <div
                              style={{
                                position: "relative" as const,
                                zIndex: 1,
                                fontSize: "11px",
                                color: t.textMuted,
                                marginLeft: "22px",
                                marginTop: "2px",
                              }}
                            >
                              {shouldShowVoters ? (
                                opt.votes.map((v) => v.voterName).join(", ")
                              ) : (
                                <span style={{ fontStyle: "italic" }}>
                                  {translate("votersHidden")}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Suggest Option form for Guests */}
                  {poll.allowGuestsToAdd && isEligibleToVote && !poll.locked && (
                    <div style={{ display: "flex", gap: "6px", marginTop: "12px" }}>
                      <Input
                        theme={t}
                        aria-label={translate("suggestAnotherOption")}
                        placeholder={translate("suggestAnotherOption")}
                        value={newOptionTexts[poll.id] ?? ""}
                        onChange={(e) => {
                          setNewOptionTexts((prev) => ({
                            ...prev,
                            [poll.id]: e.target.value,
                          }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleAddPollOption(poll.id);
                        }}
                      />
                      <Button
                        theme={t}
                        variant="secondary"
                        onClick={() => handleAddPollOption(poll.id)}
                        disabled={!newOptionTexts[poll.id]?.trim() || isPending}
                        style={{ whiteSpace: "nowrap" }}
                      >
                        {translate("suggest")}
                      </Button>
                    </div>
                  )}

                  {!poll.locked && requiresRsvp && !isRsvpEligible && (
                    <div
                      style={{
                        fontSize: "12px",
                        color: t.textMuted,
                        fontStyle: "italic",
                        marginTop: "8px",
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "6px",
                      }}
                    >
                      <span>{translate("rsvpGoingOrMaybeVoteSuggest")}</span>
                      {rsvpOpen && (
                        <a
                          href={`/e/${event.slug}/rsvp?${guestRsvp?.editToken ? `token=${encodeURIComponent(guestRsvp.editToken)}&` : ""}status=${event.maybeEnabled ? "MAYBE" : "GOING"}&return=polls`}
                          {...buttonProps(t, { variant: "link" })}
                        >
                          {translate("rsvpToVoteAction")}
                        </a>
                      )}
                    </div>
                  )}

                  {!poll.locked && !requiresRsvp && !isEligibleToVote && !isPendingGuest && (
                    <div
                      style={{
                        fontSize: "12px",
                        color: t.textMuted,
                        marginTop: "8px",
                      }}
                    >
                      {translate("enterNameToVoteHint")}
                    </div>
                  )}

                  {poll.locked && (
                    <div
                      style={{
                        fontSize: "11.5px",
                        color: t.textMuted,
                        fontStyle: "italic",
                        marginTop: "8px",
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                      }}
                    >
                      {translate("pollLockedVotingClosed")}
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
