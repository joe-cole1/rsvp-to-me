"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ClipboardList, Settings } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import { QuestionnaireFieldInput } from "@/components/rsvp/QuestionnaireFieldInput";
import { useQuestionnaireState } from "@/components/rsvp/useQuestionnaireState";
import { submitQuestionnaireResponse } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button, buttonProps } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { EventCard } from "./EventCard";
import type { EventData } from "./types";

export type ViewerQuestionnaireSubmission = {
  respondentName: string;
  updatedAt: string;
  answers: Record<string, string>;
};

export function QuestionnaireSection({
  event,
  t,
  isHost,
  initialSubmission = null,
  hasSessionName = false,
  voterNameDraft = "",
  setVoterNameDraft,
}: {
  event: EventData;
  t: ResolvedTheme;
  isHost: boolean;
  initialSubmission?: ViewerQuestionnaireSubmission | null;
  hasSessionName?: boolean;
  voterNameDraft?: string;
  setVoterNameDraft?: React.Dispatch<React.SetStateAction<string>>;
}) {
  const translate = useTranslations("Ui.Event.QuestionnaireSection");
  const { runWithCaptcha } = useCaptcha();
  const [isPending, startTransition] = useTransition();

  const {
    answers,
    setAnswers,
    fieldErrors,
    formRef,
    showErrors,
    clearFieldError,
    validate,
    fieldProps,
  } = useQuestionnaireState(() => initialSubmission?.answers ?? {});
  const [savedAt, setSavedAt] = useState<string | null>(initialSubmission?.updatedAt ?? null);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  if (event.rsvpEnabled !== false || event.rsvpFields.length === 0) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSavedNotice(false);

    const validation = validate(event.rsvpFields, translate);
    const errors = { ...validation.fieldErrors };
    if (!hasSessionName && !voterNameDraft.trim()) {
      errors.respondentName = translate("nameRequiredError");
    }
    if (!showErrors(errors, validation.subFieldErrors)) return;

    startTransition(async () => {
      try {
        const result = await runWithCaptcha("questionnaire_submit", (token) =>
          submitQuestionnaireResponse(
            {
              eventId: event.id,
              respondentName: voterNameDraft.trim(),
              answers,
            },
            token
          )
        );
        if (!result.success) {
          if ("fieldErrors" in result && result.fieldErrors) showErrors(result.fieldErrors);
          setFormError(result.error ?? translate("submitFailed"));
          return;
        }
        setAnswers(result.answers);
        setSavedAt(result.updatedAt);
        setSavedNotice(true);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : translate("submitFailed"));
      }
    });
  };

  return (
    <EventCard id="questionnaire" theme={t}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <ClipboardList size={16} style={{ color: t.accent }} aria-hidden="true" />
          <span style={{ fontWeight: 700 }}>{translate("title")}</span>
        </div>
        {isHost && (
          <a
            href={`/e/${event.slug}/settings?section=questionnaire`}
            aria-label={translate("manageQuestions")}
            title={translate("manageQuestions")}
            {...buttonProps(t, { variant: "icon" })}
          >
            <Settings size={14} aria-hidden="true" />
          </a>
        )}
      </div>

      {isHost ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <p style={{ fontSize: "13px", color: t.textSecondary, margin: 0, lineHeight: 1.5 }}>
            {translate("hostPreviewHint")}
          </p>
          <ul
            style={{
              margin: 0,
              paddingLeft: "18px",
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              fontSize: "13px",
              color: t.textPrimary,
            }}
          >
            {event.rsvpFields.map((field) => (
              <li key={field.id}>
                {field.label}
                {field.required ? ` ${translate("requiredMarker")}` : ""}
              </li>
            ))}
          </ul>
          <div>
            <a
              href={`/e/${event.slug}/settings?section=questionnaire`}
              {...buttonProps(t, { variant: "secondary", size: "sm" })}
            >
              {translate("viewResponses")}
            </a>
          </div>
        </div>
      ) : (
        <form ref={formRef} onSubmit={handleSubmit} noValidate>
          <p
            style={{
              fontSize: "13px",
              color: t.textSecondary,
              margin: "0 0 14px",
              lineHeight: 1.5,
            }}
          >
            {translate("onlyHostCanSeeAnswers")}
          </p>

          {!hasSessionName && setVoterNameDraft && (
            <Field
              theme={t}
              label={translate("yourName")}
              error={fieldErrors.respondentName}
              style={{ marginBottom: "14px" }}
            >
              <Input
                theme={t}
                required
                value={voterNameDraft}
                onChange={(e) => {
                  setVoterNameDraft(e.target.value);
                  setSavedNotice(false);
                  clearFieldError("respondentName");
                }}
                placeholder={translate("yourNamePlaceholder")}
              />
            </Field>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {event.rsvpFields.map((field) => {
              const props = fieldProps(field);
              return (
                <div key={field.id}>
                  <QuestionnaireFieldInput
                    {...props}
                    onChange={(value) => {
                      props.onChange(value);
                      setSavedNotice(false);
                    }}
                    theme={t}
                    idPrefix="event-question"
                  />
                </div>
              );
            })}
          </div>

          {Object.keys(fieldErrors).length > 0 && (
            <InlineAlert theme={t} tone="error" style={{ marginTop: "12px", marginBottom: 0 }}>
              {translate("checkFields")}
            </InlineAlert>
          )}
          {formError && (
            <div ref={errorRef} tabIndex={-1} style={{ marginTop: "12px" }}>
              <InlineAlert theme={t} tone="error" style={{ marginBottom: 0 }}>
                {formError}
              </InlineAlert>
            </div>
          )}
          {savedNotice && (
            <InlineAlert theme={t} tone="success" style={{ marginTop: "12px", marginBottom: 0 }}>
              {translate("answersSaved")}
            </InlineAlert>
          )}

          <div style={{ marginTop: "14px" }}>
            <Button theme={t} variant="primary" type="submit" disabled={isPending}>
              {isPending
                ? translate("saving")
                : savedAt
                  ? translate("updateAnswers")
                  : translate("submitAnswers")}
            </Button>
          </div>
        </form>
      )}
    </EventCard>
  );
}
