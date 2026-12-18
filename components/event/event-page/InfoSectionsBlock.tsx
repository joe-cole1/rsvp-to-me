"use client";

import { useState, useTransition, type CSSProperties } from "react";
import { useTranslations } from "next-intl";

import { Plus, X, ExternalLink, Pencil, ChevronUp, ChevronDown } from "lucide-react";
import { IconPicker } from "./IconPicker";
import {
  addInfoSection,
  removeInfoSection,
  reorderInfoSections,
  updateInfoSection,
} from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { getIconItem, ICON_SET, PRESET_CHIPS, resolveIconKey, withActivity } from "./helpers";
import type { EventData, SetEvent } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { Toast } from "@/components/ui/Feedback";

type InfoSection = EventData["infoSections"][number];
type SectionDraft = { iconKey: string; content: string; url: string; title: string };

const emptyDraft = (iconKey: string): SectionDraft => ({
  iconKey,
  content: "",
  url: "",
  title: "",
});

const isBlank = (draft: SectionDraft) => !draft.content.trim() && !draft.url.trim();

const toSectionInput = (draft: SectionDraft) => ({
  type: draft.iconKey,
  title: draft.title.trim() || null,
  content: draft.content,
  url: draft.url || null,
});

/** The icon, text, amount and link of one section, and Save / Cancel. */
function SectionFields({
  t,
  draft,
  onChange,
  onSave,
  onCancel,
  fieldStyle,
}: {
  t: ResolvedTheme;
  draft: SectionDraft;
  onChange: (draft: SectionDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  fieldStyle?: CSSProperties;
}) {
  const shared = useTranslations("Ui.Event.shared");
  const translate = useTranslations("Ui.Event.InfoSectionsBlock");
  const placeholder = shared(
    "placeholders." +
      (PRESET_CHIPS.some(({ key }) => key === draft.iconKey) ? draft.iconKey : "default")
  );

  return (
    <>
      <IconPicker
        selected={draft.iconKey}
        onSelect={(iconKey) => onChange({ ...draft, iconKey })}
        t={t}
      />
      <Textarea
        theme={t}
        aria-label={placeholder}
        style={{ resize: "none", ...fieldStyle }}
        rows={2}
        placeholder={placeholder}
        value={draft.content}
        onChange={(e) => onChange({ ...draft, content: e.target.value })}
        autoFocus
      />
      {(draft.iconKey === "zelle" || draft.iconKey === "venmo") && (
        <Input
          theme={t}
          style={fieldStyle}
          type="text"
          aria-label={translate("suggestedDonationAmountOptionalEG")}
          placeholder={translate("suggestedDonationAmountOptionalEG")}
          value={draft.title}
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
        />
      )}
      <Input
        theme={t}
        style={fieldStyle}
        type="url"
        aria-label={translate("linkOptional")}
        placeholder={translate("linkOptional")}
        value={draft.url}
        onChange={(e) => onChange({ ...draft, url: e.target.value })}
      />
      <div style={{ display: "flex", gap: "8px" }}>
        <Button theme={t} variant="primary" onClick={onSave} style={{ flex: 1 }}>
          {translate("save")}
        </Button>
        <Button theme={t} variant="secondary" onClick={onCancel}>
          {translate("cancel")}
        </Button>
      </div>
    </>
  );
}

export function InfoSectionsBlock({
  event,
  setEvent,
  t,
  isHost,
}: {
  event: EventData;
  setEvent: SetEvent;
  t: ResolvedTheme;
  isHost: boolean;
}) {
  const shared = useTranslations("Ui.Event.shared");
  const translate = useTranslations("Ui.Event.InfoSectionsBlock");
  const common = useTranslations("Ui.Common");
  const { runWithCaptcha } = useCaptcha();
  const [, startTransition] = useTransition();
  const [adding, setAdding] = useState<SectionDraft | null>(null);
  const [editing, setEditing] = useState<{ id: string; draft: SectionDraft } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    section: InfoSection;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  const addSection = (draft: SectionDraft) => {
    if (isBlank(draft)) return;
    const input = toSectionInput(draft);
    startTransition(async () => {
      const result = await runWithCaptcha("event_content", (token) =>
        addInfoSection({ eventId: event.id, ...input, order: event.infoSections.length }, token)
      );
      if (!result.success) return;
      setEvent((e) =>
        withActivity(
          {
            ...e,
            infoSections: [
              ...e.infoSections,
              { id: result.id!, ...input, order: e.infoSections.length },
            ],
          },
          result.activityEvent
        )
      );
      setAdding(null);
    });
  };

  const saveSection = (id: string, draft: SectionDraft) => {
    if (isBlank(draft)) return;
    const input = toSectionInput(draft);
    startTransition(async () => {
      await runWithCaptcha("event_content", (token) => updateInfoSection(id, input, token));
      setEvent((e) => ({
        ...e,
        infoSections: e.infoSections.map((s) => (s.id === id ? { ...s, ...input } : s)),
      }));
      setEditing(null);
    });
  };

  const deleteSection = (section: InfoSection) => {
    // Optimistically hide; commit to DB after 5s unless undone
    setEvent((e) => ({ ...e, infoSections: e.infoSections.filter((s) => s.id !== section.id) }));
    if (pendingDelete) {
      clearTimeout(pendingDelete.timer);
      startTransition(() => removeInfoSection(pendingDelete.section.id).then(() => {}));
    }
    const timer = setTimeout(() => {
      startTransition(async () => {
        const result = await removeInfoSection(section.id);
        setEvent((e) => withActivity(e, result?.activityEvent));
      });
      setPendingDelete(null);
    }, 5000);
    setPendingDelete({ section, timer });
  };

  const undoDelete = () => {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timer);
    setEvent((e) => ({
      ...e,
      infoSections: [...e.infoSections, pendingDelete.section].sort((a, b) => a.order - b.order),
    }));
    setPendingDelete(null);
  };

  const moveSection = (index: number, direction: -1 | 1) => {
    const previous = event.infoSections;
    const reordered = [...previous];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(index + direction, 0, moved);
    const infoSections = reordered.map((sec, order) => ({ ...sec, order }));

    startTransition(async () => {
      setEvent((e) => ({ ...e, infoSections }));
      const result = await reorderInfoSections(
        event.id,
        infoSections.map((s) => s.id)
      );
      // Revert to original on failure
      if (!result.success) setEvent((e) => ({ ...e, infoSections: previous }));
    });
  };

  return (
    <>
      {/* ── Info sections ── */}
      {event.infoSections.length > 0 && (
        <EventCard theme={t} flush>
          {event.infoSections.map((sec, i) => {
            const item = getIconItem(sec.type);
            const Icon = item.icon;
            let displayContent = sec.content;
            let targetUrl = sec.url;

            if (sec.type === "venmo") {
              if (!displayContent.startsWith("Venmo:")) {
                displayContent = `Venmo: ${displayContent}`;
              }
              if (!targetUrl) {
                const rawUsername = sec.content.replace(/^Venmo:\s*/i, "").trim();
                if (rawUsername && !rawUsername.includes("://") && !rawUsername.includes(".")) {
                  const cleanUsername = rawUsername.replace(/^@/, "");
                  targetUrl = `https://venmo.com/${cleanUsername}`;
                }
              }
            } else if (sec.type === "zelle") {
              if (!displayContent.startsWith("Zelle:")) {
                displayContent = `Zelle: ${displayContent}`;
              }
            }
            return (
              <div key={sec.id} style={{ borderTop: i > 0 ? `1px solid ${t.cardBorder}` : "none" }}>
                {editing?.id === sec.id ? (
                  <div
                    style={{
                      padding: "14px 16px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <SectionFields
                      t={t}
                      draft={editing.draft}
                      onChange={(draft) => setEditing({ id: sec.id, draft })}
                      onSave={() => saveSection(sec.id, editing.draft)}
                      onCancel={() => setEditing(null)}
                    />
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      gap: "10px",
                      alignItems: "center",
                      padding: "6px 8px 6px 16px",
                      minHeight: "44px",
                      boxSizing: "border-box",
                    }}
                  >
                    <Icon size={15} style={{ color: t.accent, flexShrink: 0 }} aria-hidden="true" />
                    <div style={{ flex: 1, fontSize: "13px" }}>
                      {targetUrl ? (
                        <a
                          href={targetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: t.accentText, textDecoration: "none" }}
                        >
                          {displayContent}{" "}
                          <ExternalLink
                            size={11}
                            style={{ display: "inline", verticalAlign: "middle" }}
                          />
                        </a>
                      ) : (
                        <span style={{ color: t.textSecondary }}>{displayContent}</span>
                      )}
                      {sec.title && (sec.type === "zelle" || sec.type === "venmo") && (
                        <span style={{ marginLeft: "6px", color: t.textMuted, fontSize: "12px" }}>
                          {translate("donation", { amount: sec.title })}
                        </span>
                      )}
                    </div>
                    {isHost && (
                      <>
                        {i > 0 && (
                          <Button
                            theme={t}
                            variant="icon"
                            size="sm"
                            onClick={() => moveSection(i, -1)}
                            aria-label={translate("moveUp")}
                            title={translate("moveUp")}
                          >
                            <ChevronUp size={16} aria-hidden="true" />
                          </Button>
                        )}
                        {i < event.infoSections.length - 1 && (
                          <Button
                            theme={t}
                            variant="icon"
                            size="sm"
                            onClick={() => moveSection(i, 1)}
                            aria-label={translate("moveDown")}
                            title={translate("moveDown")}
                          >
                            <ChevronDown size={16} aria-hidden="true" />
                          </Button>
                        )}
                        <Button
                          theme={t}
                          variant="icon"
                          size="sm"
                          onClick={() =>
                            setEditing({
                              id: sec.id,
                              draft: {
                                iconKey: resolveIconKey(sec.type),
                                content: sec.content,
                                url: sec.url ?? "",
                                title: sec.title ?? "",
                              },
                            })
                          }
                          aria-label={`${common("edit")}: ${displayContent}`}
                          title={common("edit")}
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </Button>
                        <Button
                          theme={t}
                          variant="icon"
                          size="sm"
                          onClick={() => deleteSection(sec)}
                          aria-label={`${common("remove")}: ${displayContent}`}
                          title={common("remove")}
                        >
                          <X size={14} aria-hidden="true" />
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </EventCard>
      )}

      {/* ── Undo delete toast ── */}
      <Toast
        theme={t}
        toast={pendingDelete ? { tone: "info", message: translate("sectionRemoved") } : null}
        action={{ label: translate("undo"), onClick: undoDelete }}
      />

      {/* ── Add info section (host only) ── */}
      {isHost &&
        (adding ? (
          <EventCard theme={t} style={{ marginBottom: "24px" }}>
            <SectionFields
              t={t}
              draft={adding}
              onChange={setAdding}
              onSave={() => addSection(adding)}
              onCancel={() => setAdding(null)}
              fieldStyle={{ marginBottom: "10px" }}
            />
          </EventCard>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "24px" }}>
            {PRESET_CHIPS.filter((p) => !event.infoSections.some((s) => s.type === p.key)).map(
              (preset) => {
                const Icon = preset.icon;
                return (
                  <Button
                    key={preset.key}
                    theme={t}
                    variant="add"
                    size="sm"
                    onClick={() => setAdding(emptyDraft(preset.key))}
                  >
                    <Icon size={14} aria-hidden="true" />
                    {shared("chips." + preset.key)}
                  </Button>
                );
              }
            )}
            <Button
              theme={t}
              variant="add"
              size="sm"
              onClick={() => setAdding(emptyDraft(ICON_SET[0].key))}
            >
              <Plus size={14} aria-hidden="true" />
              {translate("addCustom")}
            </Button>
          </div>
        ))}
    </>
  );
}
