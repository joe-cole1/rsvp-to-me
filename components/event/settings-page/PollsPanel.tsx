"use client";

import { useTranslations } from "next-intl";

import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import {
  addPollOption,
  createPoll,
  deletePoll,
  deletePollOption,
  updatePollSettings,
} from "@/app/actions/event";
import type { EventInput, PollEntry, RunSave } from "./types";
import { Section } from "./ui";
import { Button } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Check, Input, Label } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";

const EMPTY_POLL = {
  question: "",
  options: ["", ""],
  multiChoice: false,
  allowGuestsToAdd: true,
  hideVoters: false,
  requireRsvp: true,
};

/**
 * The event's polls and what the host is typing. The page calls this, not the panel:
 * the panel unmounts when the host opens another section, and these must not.
 */
export function usePollsEditor(event: EventInput, runSave: RunSave) {
  const { runWithCaptcha } = useCaptcha();
  const [polls, setPolls] = useState<PollEntry[]>(event.polls || []);
  const [newPoll, setNewPoll] = useState(EMPTY_POLL);
  const [optionDrafts, setOptionDrafts] = useState<Record<string, string>>({});
  const editNewPoll = (patch: Partial<typeof EMPTY_POLL>) =>
    setNewPoll((poll) => ({ ...poll, ...patch }));
  const setOptionDraft = (pollId: string, text: string) =>
    setOptionDrafts((drafts) => ({ ...drafts, [pollId]: text }));
  const changePoll = (pollId: string, next: (poll: PollEntry) => PollEntry) =>
    setPolls((prev) => prev.map((poll) => (poll.id === pollId ? next(poll) : poll)));

  const handleAddPoll = () => {
    const question = newPoll.question.trim();
    const options = newPoll.options.map((o) => o.trim()).filter(Boolean);
    if (!question || options.length < 2) return;
    const { multiChoice, allowGuestsToAdd, hideVoters, requireRsvp } = newPoll;

    runSave(async () => {
      const result = await runWithCaptcha("poll_manage", (token) =>
        createPoll(
          event.id,
          question,
          options,
          multiChoice,
          allowGuestsToAdd,
          hideVoters,
          token,
          requireRsvp
        )
      );
      if (!result.success || !result.id) return false;
      const created: PollEntry = {
        id: result.id,
        eventId: event.id,
        question,
        multiChoice,
        allowGuestsToAdd,
        locked: false,
        hideVoters,
        requireRsvp,
        createdAt: new Date(),
        updatedAt: new Date(),
        options: options.map((text, idx) => ({
          id: `${result.id}-opt-${idx}-${Date.now()}`,
          pollId: result.id,
          text,
          creatorName: null,
          createdAt: new Date(),
          votes: [],
        })),
      };
      setPolls((prev) => [...prev, created]);
      setNewPoll(EMPTY_POLL);
      return true;
    });
  };

  const handleDeletePoll = (pollId: string) =>
    runSave(async () => {
      await deletePoll(pollId);
      setPolls((prev) => prev.filter((p) => p.id !== pollId));
      return true;
    });

  const handleUpdatePollSettings = (
    pollId: string,
    settings: Parameters<typeof updatePollSettings>[1]
  ) =>
    runSave(async () => {
      await runWithCaptcha("poll_manage", (token) => updatePollSettings(pollId, settings, token));
      changePoll(pollId, (poll) => ({ ...poll, ...settings }));
      return true;
    });

  const handleAddPollOption = (pollId: string) => {
    const text = optionDrafts[pollId]?.trim();
    if (!text) return;

    runSave(async () => {
      const result = await runWithCaptcha("poll_option", (token) =>
        addPollOption(pollId, text, "Host", undefined, token)
      );
      const { id } = result;
      if (!result.success || !id) return false;
      changePoll(pollId, (poll) => ({
        ...poll,
        options: [
          ...poll.options,
          { id, pollId, text, creatorName: null, createdAt: new Date(), votes: [] },
        ],
      }));
      setOptionDraft(pollId, "");
      return true;
    });
  };

  const handleDeletePollOption = (pollId: string, optionId: string) =>
    runSave(async () => {
      await deletePollOption(pollId, optionId);
      changePoll(pollId, (poll) => ({
        ...poll,
        options: poll.options.filter((o) => o.id !== optionId),
      }));
      return true;
    });

  return {
    polls,
    newPoll,
    editNewPoll,
    optionDrafts,
    setOptionDraft,
    handleAddPoll,
    handleDeletePoll,
    handleUpdatePollSettings,
    handleAddPollOption,
    handleDeletePollOption,
  };
}

export function PollsPanel({
  rsvpEnabled = true,
  editor,
  isPending,
  t,
}: {
  rsvpEnabled?: boolean;
  editor: ReturnType<typeof usePollsEditor>;
  isPending: boolean;
  t: ResolvedTheme;
}) {
  const { polls, newPoll, editNewPoll, optionDrafts, setOptionDraft } = editor;
  const translate = useTranslations("Ui.Event.PollsPanel");

  const [addingPoll, setAddingPoll] = useState(false);
  const checkRow: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    fontSize: "13px",
    color: t.textSecondary,
    cursor: "pointer",
  };

  return (
    <Section title={translate("managePolls")} t={t}>
      {/* Create Poll Form */}
      {addingPoll ? (
        <div
          style={{
            padding: "16px",
            borderRadius: "12px",
            border: `1px solid ${t.inputBorder}`,
            marginBottom: "20px",
          }}
        >
          <div
            style={{
              fontWeight: 700,
              fontSize: "14px",
              color: t.textPrimary,
              marginBottom: "12px",
            }}
          >
            {translate("createNewPoll")}
          </div>
          <div style={{ marginBottom: "12px" }}>
            <Input
              theme={t}
              aria-label={translate("createNewPoll")}
              placeholder={translate("askQuestionEGWhatDay")}
              value={newPoll.question}
              onChange={(e) => editNewPoll({ question: e.target.value })}
            />
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              marginBottom: "12px",
            }}
          >
            <Label theme={t} style={{ marginBottom: 0 }}>
              {translate("options")}
            </Label>
            {newPoll.options.map((opt, idx) => (
              <div key={idx} style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <Input
                  theme={t}
                  aria-label={translate("optionPlaceholder", { number: idx + 1 })}
                  placeholder={translate("optionPlaceholder", { number: idx + 1 })}
                  value={opt}
                  onChange={(e) => {
                    const updated = [...newPoll.options];
                    updated[idx] = e.target.value;
                    editNewPoll({ options: updated });
                  }}
                />
                {newPoll.options.length > 2 && (
                  <Button
                    theme={t}
                    variant="icon"
                    type="button"
                    aria-label={`${translate("delete")}: ${translate("optionPlaceholder", { number: idx + 1 })}`}
                    onClick={() =>
                      editNewPoll({ options: newPoll.options.filter((_, i) => i !== idx) })
                    }
                  >
                    <X size={16} aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}
            <Button
              theme={t}
              variant="add"
              size="sm"
              type="button"
              onClick={() => editNewPoll({ options: [...newPoll.options, ""] })}
              style={{ alignSelf: "flex-start" }}
            >
              <Plus size={14} aria-hidden="true" /> {translate("addOption")}
            </Button>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              marginBottom: "16px",
            }}
          >
            <label style={checkRow}>
              <Check
                theme={t}
                checked={newPoll.multiChoice}
                onChange={(e) => editNewPoll({ multiChoice: e.target.checked })}
              />
              <span>{translate("allowVotingMultipleOptions")}</span>
            </label>
            <label style={checkRow}>
              <Check
                theme={t}
                checked={newPoll.allowGuestsToAdd}
                onChange={(e) => editNewPoll({ allowGuestsToAdd: e.target.checked })}
              />
              <span>{translate("allowGuestsSuggestOptions")}</span>
            </label>
            <label style={checkRow}>
              <Check
                theme={t}
                checked={newPoll.hideVoters}
                onChange={(e) => editNewPoll({ hideVoters: e.target.checked })}
              />
              <span>{translate("hideVoterNamesOtherGuests")}</span>
            </label>
            {rsvpEnabled && (
              <label style={checkRow}>
                <Check
                  theme={t}
                  checked={newPoll.requireRsvp}
                  onChange={(e) => editNewPoll({ requireRsvp: e.target.checked })}
                />
                <span>{translate("requireRsvpVote")}</span>
              </label>
            )}
          </div>

          <div style={{ display: "flex", gap: "8px" }}>
            <Button
              theme={t}
              variant="primary"
              type="button"
              onClick={() => {
                editor.handleAddPoll();
                setAddingPoll(false);
              }}
              disabled={
                !newPoll.question.trim() ||
                newPoll.options.filter((o) => o.trim()).length < 2 ||
                isPending
              }
              style={{ flex: 1 }}
            >
              {translate("createPoll")}
            </Button>
            <Button
              theme={t}
              variant="secondary"
              type="button"
              onClick={() => {
                setAddingPoll(false);
                editNewPoll({ question: EMPTY_POLL.question, options: EMPTY_POLL.options });
              }}
              style={{ flex: 1 }}
            >
              {translate("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          theme={t}
          variant="add"
          fullWidth
          onClick={() => setAddingPoll(true)}
          style={{ marginBottom: "20px" }}
        >
          <Plus size={14} aria-hidden="true" /> {translate("addPoll")}
        </Button>
      )}

      {/* List Existing Polls */}
      <div>
        <div
          style={{
            fontWeight: 700,
            fontSize: "14px",
            color: t.textPrimary,
            marginBottom: "12px",
          }}
        >
          {translate("activePolls")}
          {polls.length})
        </div>
        {polls.length === 0 ? (
          <div style={{ fontSize: "13px", color: t.textSecondary }}>
            {translate("noPollsCreatedYetUseForm")}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            {polls.map((poll) => (
              <div
                key={poll.id}
                style={{
                  border: `1px solid ${t.inputBorder}`,
                  borderRadius: "12px",
                  padding: "14px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    marginBottom: "8px",
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: "14px", color: t.textPrimary }}>
                    {poll.question}
                  </div>
                  <Button
                    theme={t}
                    variant="destructive"
                    size="sm"
                    type="button"
                    onClick={() => editor.handleDeletePoll(poll.id)}
                  >
                    {translate("delete")}
                  </Button>
                </div>

                {/* Poll options list with delete buttons */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    marginBottom: "12px",
                  }}
                >
                  {poll.options.map((opt) => (
                    <div
                      key={opt.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        minHeight: "40px",
                        boxSizing: "border-box",
                        background: t.inputBg,
                        padding: "0 4px 0 12px",
                        borderRadius: "10px",
                        fontSize: "13px",
                      }}
                    >
                      <span style={{ color: t.textSecondary }}>
                        {opt.text} {translate("voteCount", { count: opt.votes.length })}
                      </span>
                      {poll.options.length > 2 && (
                        <Button
                          theme={t}
                          variant="icon"
                          size="sm"
                          type="button"
                          aria-label={`${translate("delete")}: ${opt.text}`}
                          onClick={() => editor.handleDeletePollOption(poll.id, opt.id)}
                        >
                          <X size={14} aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  ))}

                  {/* Add option to existing poll */}
                  <div style={{ display: "flex", gap: "6px", marginTop: "4px" }}>
                    <Input
                      theme={t}
                      aria-label={translate("addOption2")}
                      placeholder={translate("addOption2")}
                      value={optionDrafts[poll.id] ?? ""}
                      onChange={(e) => setOptionDraft(poll.id, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") editor.handleAddPollOption(poll.id);
                      }}
                    />
                    <Button
                      theme={t}
                      variant="secondary"
                      type="button"
                      onClick={() => editor.handleAddPollOption(poll.id)}
                    >
                      {translate("add")}
                    </Button>
                  </div>
                </div>

                {/* Poll controls */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    borderTop: `1px solid ${t.cardBorder}`,
                    paddingTop: "8px",
                  }}
                >
                  <Toggle
                    label={translate("lockedClosedVoting")}
                    value={poll.locked}
                    onChange={(val) => editor.handleUpdatePollSettings(poll.id, { locked: val })}
                    theme={t}
                    style={{ marginBottom: 0 }}
                  />
                  <Toggle
                    label={translate("multiChoiceVoting")}
                    value={poll.multiChoice}
                    onChange={(val) =>
                      editor.handleUpdatePollSettings(poll.id, { multiChoice: val })
                    }
                    theme={t}
                    style={{ marginBottom: 0 }}
                  />
                  <Toggle
                    label={translate("allowGuestsAddOptions")}
                    value={poll.allowGuestsToAdd}
                    onChange={(val) =>
                      editor.handleUpdatePollSettings(poll.id, { allowGuestsToAdd: val })
                    }
                    theme={t}
                    style={{ marginBottom: 0 }}
                  />
                  <Toggle
                    label={translate("hideVoterNames")}
                    value={poll.hideVoters}
                    onChange={(val) =>
                      editor.handleUpdatePollSettings(poll.id, { hideVoters: val })
                    }
                    theme={t}
                    style={{ marginBottom: 0 }}
                  />
                  {rsvpEnabled && (
                    <Toggle
                      label={translate("requireRsvpVote")}
                      value={poll.requireRsvp !== false}
                      onChange={(val) =>
                        editor.handleUpdatePollSettings(poll.id, { requireRsvp: val })
                      }
                      theme={t}
                      style={{ marginBottom: 0 }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Section>
  );
}
