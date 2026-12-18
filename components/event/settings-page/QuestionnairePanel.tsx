"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Plus, X } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import {
  QUESTIONNAIRE_TEMPLATES,
  formatRsvpAnswerForDisplay,
  parseTermsFieldConfig,
  serializeTermsFieldConfig,
  type QuestionnaireTemplateId,
  type RsvpFieldTypeValue,
} from "@/lib/rsvp-fields";
import { normalizeTermsConfig } from "@/lib/terms-config";
import { addRsvpField, deleteRsvpField, updateRsvpField } from "@/app/actions/event";
import type { EventInput, QuestionnaireResponseEntry, RsvpFieldEntry, RunSave } from "./types";
import { formatOptionsForTextarea, serializeOptionsForDb } from "./helpers";
import { Section } from "./ui";
import { Button, buttonProps } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Check, Field, Input, Label, Select, Textarea } from "@/components/ui/Field";

/** A question's typed fields, which save when the host leaves them. */
type FieldDraft = {
  label: string;
  description: string;
  options: string;
  termsText: string;
  termsUrl: string;
};

type NewField = FieldDraft & {
  fieldType: RsvpFieldTypeValue;
  required: boolean;
  goingOnly: boolean;
};

const EMPTY_FIELD: NewField = {
  label: "",
  description: "",
  options: "",
  termsText: "",
  termsUrl: "",
  fieldType: "TEXT",
  required: false,
  goingOnly: false,
};

function draftOf(field: RsvpFieldEntry): FieldDraft {
  const terms = parseTermsFieldConfig(field.fieldType === "TERMS" ? field.options : null);
  return {
    label: field.label,
    description: field.description ?? "",
    options: formatOptionsForTextarea(field.options),
    termsText: terms.text,
    termsUrl: terms.url,
  };
}

/**
 * The event's questions and everything being typed. The page calls this, not the
 * panel: the panel unmounts when the host opens another section, and these must not.
 */
export function useQuestionnaireEditor(event: EventInput, runSave: RunSave) {
  const translate = useTranslations("Ui.Event.QuestionnairePanel");
  const { runWithCaptcha } = useCaptcha();
  const [fields, setFields] = useState<RsvpFieldEntry[]>(event.rsvpFields);
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() =>
    Object.fromEntries(event.rsvpFields.map((f) => [f.id, draftOf(f)]))
  );
  const [addingField, setAddingField] = useState(false);
  const [newField, setNewField] = useState(EMPTY_FIELD);
  /** Invalid terms links by question id, or `new` for the question being added. */
  const [termsErrors, setTermsErrors] = useState<Record<string, string | null>>({});

  const editDraft = (fieldId: string, patch: Partial<FieldDraft>) =>
    setDrafts((prev) => ({ ...prev, [fieldId]: { ...prev[fieldId], ...patch } }));
  const editNewField = (patch: Partial<NewField>) => setNewField((prev) => ({ ...prev, ...patch }));
  const setTermsError = (key: string, message: string | null) =>
    setTermsErrors((prev) => ({ ...prev, [key]: message }));

  const checkTerms = (key: string, draft: FieldDraft) => {
    const terms = normalizeTermsConfig({ text: draft.termsText, url: draft.termsUrl.trim() });
    setTermsError(key, terms ? null : translate("invalidTermsUrl"));
    return terms;
  };

  const handleSelectTemplate = (templateId: QuestionnaireTemplateId) => {
    const spec = QUESTIONNAIRE_TEMPLATES.find((tpl) => tpl.id === templateId);
    if (!spec) return;
    setNewField({
      ...EMPTY_FIELD,
      fieldType: spec.fieldType,
      label: translate(`templates.${templateId}.label`),
      description: spec.hasDescription ? translate(`templates.${templateId}.description`) : "",
      required: spec.required,
      goingOnly: spec.goingOnly,
      options: spec.hasOptionsList ? translate(`templates.${templateId}.options`) : "",
    });
    setTermsError("new", null);
    setAddingField(true);
  };

  const handleAddField = () => {
    const { fieldType, required, goingOnly } = newField;
    const label = newField.label.trim();
    if (!label) return;
    let options: string | undefined;
    if (fieldType === "SELECT" || fieldType === "CHECKBOX") {
      options = serializeOptionsForDb(newField.options);
    } else if (fieldType === "TERMS") {
      const terms = checkTerms("new", newField);
      if (!terms) return;
      options = serializeTermsFieldConfig(terms) ?? undefined;
    }
    const description = newField.description.trim() || null;

    runSave(async () => {
      const result = await runWithCaptcha("rsvp_field", (token) =>
        addRsvpField(
          event.id,
          { label, description, fieldType, required, goingOnly, options, order: fields.length },
          token
        )
      );
      if (!result.success) return false;
      const added = {
        id: result.id!,
        label,
        description,
        fieldType,
        required,
        goingOnly,
        options: options ?? null,
      };
      setFields((prev) => [...prev, { ...added, order: prev.length }]);
      editDraft(added.id, draftOf({ ...added, order: fields.length }));
      setNewField(EMPTY_FIELD);
      setAddingField(false);
      return true;
    });
  };

  const saveField = (
    fieldId: string,
    patch: Parameters<typeof updateRsvpField>[1],
    savedDraft?: Partial<FieldDraft>
  ) =>
    runSave(async () => {
      await runWithCaptcha("rsvp_field", (token) => updateRsvpField(fieldId, patch, token));
      setFields((prev) => prev.map((x) => (x.id === fieldId ? { ...x, ...patch } : x)));
      if (savedDraft) editDraft(fieldId, savedDraft);
      return true;
    });

  const handleUpdateFieldType = (fieldId: string, fieldType: RsvpFieldTypeValue) =>
    runSave(async () => {
      const result = await runWithCaptcha("rsvp_field", (token) =>
        updateRsvpField(fieldId, { fieldType }, token)
      );
      // #953: the server re-derives options for the new type; show what it saved.
      const options = result.options ?? null;
      const terms = parseTermsFieldConfig(fieldType === "TERMS" ? options : null);
      setFields((prev) => prev.map((x) => (x.id === fieldId ? { ...x, fieldType, options } : x)));
      editDraft(fieldId, {
        options: formatOptionsForTextarea(options),
        termsText: terms.text,
        termsUrl: terms.url,
      });
      return true;
    });

  const handleUpdateFieldLabel = (fieldId: string) => {
    const label = drafts[fieldId].label.trim();
    if (label) saveField(fieldId, { label });
  };

  const handleUpdateFieldTerms = (fieldId: string) => {
    const terms = checkTerms(fieldId, drafts[fieldId]);
    if (!terms) return;
    saveField(fieldId, { options: serializeTermsFieldConfig(terms) }, { termsUrl: terms.url });
  };

  const handleDeleteField = (fieldId: string) =>
    runSave(async () => {
      await deleteRsvpField(fieldId);
      setFields((prev) => prev.filter((x) => x.id !== fieldId));
      return true;
    });

  return {
    fields,
    drafts,
    editDraft,
    addingField,
    setAddingField,
    newField,
    editNewField,
    termsErrors,
    handleSelectTemplate,
    handleAddField,
    saveField,
    handleUpdateFieldType,
    handleUpdateFieldLabel,
    handleUpdateFieldTerms,
    handleDeleteField,
  };
}

export function QuestionnairePanel({
  rsvpEnabled,
  eventSlug,
  responses,
  editor,
  isPending,
  t,
}: {
  rsvpEnabled: boolean;
  eventSlug: string;
  responses: QuestionnaireResponseEntry[];
  editor: ReturnType<typeof useQuestionnaireEditor>;
  isPending: boolean;
  t: ResolvedTheme;
}) {
  const { fields, drafts, editDraft, addingField, setAddingField, newField, editNewField } = editor;
  const { termsErrors, saveField } = editor;
  const translate = useTranslations("Ui.Event.QuestionnairePanel");
  const common = useTranslations("Ui.Common");
  const block: React.CSSProperties = {
    border: `1px solid ${t.inputBorder}`,
    borderRadius: "12px",
    padding: "14px",
  };
  const checkLabel: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    cursor: "pointer",
    fontSize: "13px",
    color: t.textSecondary,
    whiteSpace: "nowrap",
  };
  const typeOptions = (
    <>
      <option value="TEXT">{translate("shortText")}</option>
      <option value="TEXTAREA">{translate("longText")}</option>
      <option value="SELECT">{translate("multipleChoice")}</option>
      <option value="CHECKBOX">{translate("checkboxes")}</option>
      <option value="PHONE">{translate("phoneNumber")}</option>
      <option value="ADDRESS">{translate("mailingAddress")}</option>
      <option value="TERMS">{translate("termsWaiver")}</option>
    </>
  );

  return (
    <Section title={translate("questionnaire")} t={t}>
      <div
        style={{
          fontSize: "13px",
          color: t.textSecondary,
          marginBottom: "16px",
          lineHeight: "1.5",
        }}
      >
        {rsvpEnabled
          ? translate("addCustomQuestionsGatherExtraInformation")
          : translate("addCustomQuestionsInfoOnly")}
      </div>

      <div style={{ marginBottom: "16px" }}>
        <Label theme={t} style={{ marginBottom: "8px" }}>
          {translate("quickAddTemplates")}
        </Label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          {QUESTIONNAIRE_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.id}
              theme={t}
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => editor.handleSelectTemplate(tpl.id)}
            >
              <Plus size={13} aria-hidden="true" />
              {translate(`templates.${tpl.id}.button`)}
            </Button>
          ))}
        </div>
      </div>

      {fields.length > 0 && (
        <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "10px" }}>
          {fields.map((f) => (
            <div key={f.id} style={block}>
              {/* Top row: type select + required + goingOnly + delete */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "8px",
                  marginBottom: "10px",
                }}
              >
                <Select
                  theme={t}
                  aria-label={translate("questionType")}
                  value={f.fieldType}
                  disabled={f.hasAnswers}
                  aria-describedby={f.hasAnswers ? `field-type-locked-${f.id}` : undefined}
                  onChange={(e) =>
                    editor.handleUpdateFieldType(f.id, e.target.value as RsvpFieldTypeValue)
                  }
                  style={{ flex: "1 1 160px", width: "auto" }}
                >
                  {typeOptions}
                </Select>
                <label style={checkLabel}>
                  <Check
                    theme={t}
                    checked={f.required}
                    onChange={(e) => saveField(f.id, { required: e.target.checked })}
                  />
                  {translate("required")}
                </label>
                {rsvpEnabled && (
                  <label style={checkLabel}>
                    <Check
                      theme={t}
                      checked={Boolean(f.goingOnly)}
                      onChange={(e) => saveField(f.id, { goingOnly: e.target.checked })}
                    />
                    {translate("goingOnly")}
                  </label>
                )}
                <Button
                  theme={t}
                  variant="icon"
                  aria-label={`${common("remove")}: ${f.label}`}
                  onClick={() => editor.handleDeleteField(f.id)}
                >
                  <X size={16} aria-hidden="true" />
                </Button>
              </div>
              {/* #953: stored answers are read by type, so it is fixed once guests answer. */}
              {f.hasAnswers && (
                <p
                  id={`field-type-locked-${f.id}`}
                  style={{ fontSize: "13px", color: t.textSecondary, margin: "-2px 0 10px" }}
                >
                  {translate("typeLockedHint")}
                </p>
              )}
              {/* Label input */}
              <Input
                theme={t}
                aria-label={translate("questionText")}
                value={drafts[f.id].label}
                onChange={(e) => editDraft(f.id, { label: e.target.value })}
                onBlur={() => editor.handleUpdateFieldLabel(f.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={translate("questionText")}
                style={{ marginBottom: "8px" }}
              />
              {/* Optional helper blurb */}
              <Input
                theme={t}
                aria-label={translate("descriptionLabel")}
                maxLength={500}
                value={drafts[f.id].description}
                onChange={(e) => editDraft(f.id, { description: e.target.value })}
                onBlur={() =>
                  saveField(f.id, { description: drafts[f.id].description.trim() || null })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={translate("descriptionPlaceholder")}
                style={{
                  marginBottom:
                    f.fieldType === "SELECT" ||
                    f.fieldType === "CHECKBOX" ||
                    f.fieldType === "TERMS"
                      ? "8px"
                      : 0,
                }}
              />
              {/* Options textarea for SELECT/CHECKBOX */}
              {(f.fieldType === "SELECT" || f.fieldType === "CHECKBOX") && (
                <Textarea
                  theme={t}
                  aria-label={translate("optionsOnePerLine")}
                  value={drafts[f.id].options}
                  onChange={(e) => editDraft(f.id, { options: e.target.value })}
                  onBlur={() =>
                    saveField(f.id, { options: serializeOptionsForDb(drafts[f.id].options) })
                  }
                  placeholder={translate("optionsOnePerLine")}
                  rows={3}
                />
              )}
              {/* Terms text + external link for TERMS */}
              {f.fieldType === "TERMS" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <Field theme={t} label={translate("termsTextLabel")} style={{ marginBottom: 0 }}>
                    <Textarea
                      theme={t}
                      value={drafts[f.id].termsText}
                      onChange={(e) => editDraft(f.id, { termsText: e.target.value })}
                      onBlur={() => editor.handleUpdateFieldTerms(f.id)}
                      placeholder={translate("termsTextPlaceholder")}
                      rows={6}
                      style={{
                        resize: "vertical",
                        maxHeight: "220px",
                        overflowY: "auto",
                      }}
                    />
                  </Field>
                  <Field
                    theme={t}
                    label={translate("termsUrlLabel")}
                    error={termsErrors[f.id]}
                    style={{ marginBottom: 0 }}
                  >
                    <Input
                      theme={t}
                      type="url"
                      value={drafts[f.id].termsUrl}
                      onChange={(e) => editDraft(f.id, { termsUrl: e.target.value })}
                      onBlur={() => editor.handleUpdateFieldTerms(f.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                      placeholder={translate("termsUrlPlaceholder")}
                    />
                  </Field>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {addingField ? (
        <div
          style={{
            ...block,
            marginTop: "12px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <Select
              theme={t}
              aria-label={translate("questionType")}
              value={newField.fieldType}
              onChange={(e) => editNewField({ fieldType: e.target.value as RsvpFieldTypeValue })}
              style={{ flex: "1 1 160px", width: "auto" }}
            >
              {typeOptions}
            </Select>
            <label style={checkLabel}>
              <Check
                theme={t}
                checked={newField.required}
                onChange={(e) => editNewField({ required: e.target.checked })}
              />
              {translate("required")}
            </label>
            {rsvpEnabled && (
              <label style={checkLabel}>
                <Check
                  theme={t}
                  checked={newField.goingOnly}
                  onChange={(e) => editNewField({ goingOnly: e.target.checked })}
                />
                {translate("goingOnly")}
              </label>
            )}
          </div>
          <Input
            theme={t}
            aria-label={translate("questionText2")}
            value={newField.label}
            onChange={(e) => editNewField({ label: e.target.value })}
            placeholder={translate("questionText2")}
          />
          <Input
            theme={t}
            aria-label={translate("descriptionLabel")}
            maxLength={500}
            value={newField.description}
            onChange={(e) => editNewField({ description: e.target.value })}
            placeholder={translate("descriptionPlaceholder")}
          />
          {(newField.fieldType === "SELECT" || newField.fieldType === "CHECKBOX") && (
            <Textarea
              theme={t}
              aria-label={translate("optionsOnePerLine")}
              value={newField.options}
              onChange={(e) => editNewField({ options: e.target.value })}
              placeholder={translate("optionsOnePerLine")}
              rows={3}
            />
          )}
          {newField.fieldType === "TERMS" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <Field theme={t} label={translate("termsTextLabel")} style={{ marginBottom: 0 }}>
                <Textarea
                  theme={t}
                  value={newField.termsText}
                  onChange={(e) => editNewField({ termsText: e.target.value })}
                  placeholder={translate("termsTextPlaceholder")}
                  rows={6}
                  style={{
                    resize: "vertical",
                    maxHeight: "220px",
                    overflowY: "auto",
                  }}
                />
              </Field>
              <Field
                theme={t}
                label={translate("termsUrlLabel")}
                error={termsErrors.new}
                style={{ marginBottom: 0 }}
              >
                <Input
                  theme={t}
                  type="url"
                  value={newField.termsUrl}
                  onChange={(e) => editNewField({ termsUrl: e.target.value })}
                  placeholder={translate("termsUrlPlaceholder")}
                />
              </Field>
            </div>
          )}
          <div style={{ display: "flex", gap: "6px" }}>
            <Button
              theme={t}
              variant="primary"
              onClick={editor.handleAddField}
              disabled={!newField.label.trim() || isPending}
              style={{ flex: 1 }}
            >
              {translate("addQuestion")}
            </Button>
            <Button theme={t} variant="secondary" onClick={() => setAddingField(false)}>
              {translate("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          theme={t}
          variant="add"
          fullWidth
          onClick={() => setAddingField(true)}
          style={{ marginTop: "12px" }}
        >
          <Plus size={14} aria-hidden="true" /> {translate("addQuestion")}
        </Button>
      )}

      {(fields.length > 0 || responses.length > 0) && (
        <div
          style={{
            borderTop: `1px solid ${t.cardBorder}`,
            marginTop: "20px",
            paddingTop: "16px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              marginBottom: "12px",
              flexWrap: "wrap",
            }}
          >
            <h3 style={{ fontSize: "15px", fontWeight: 700, color: t.textPrimary, margin: 0 }}>
              {translate("responsesHeading", { count: responses.length })}
            </h3>
            {responses.length > 0 && (
              <a
                href={`/e/${eventSlug}/questionnaire.csv`}
                {...buttonProps(t, { variant: "secondary", size: "sm" })}
              >
                {translate("downloadCsv")}
              </a>
            )}
          </div>
          {responses.length === 0 ? (
            <p style={{ fontSize: "13px", color: t.textSecondary, margin: 0 }}>
              {translate("noResponsesYet")}
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {responses.map((entry) => {
                const answeredFields = fields
                  .map((field) => ({
                    field,
                    value: entry.answers[field.id],
                  }))
                  .filter((item) => Boolean(item.value?.trim()));
                return (
                  <div key={entry.id} style={block}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        marginBottom: answeredFields.length > 0 ? "8px" : 0,
                      }}
                    >
                      <span style={{ fontSize: "14px", fontWeight: 700, color: t.textPrimary }}>
                        {entry.respondentName}
                      </span>
                      <span style={{ fontSize: "12px", color: t.textMuted }}>
                        {entry.source === "standalone"
                          ? translate("responseSourceEventPage")
                          : translate("responseSourceRsvp")}
                      </span>
                    </div>
                    {answeredFields.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                        {answeredFields.map(({ field, value }) => (
                          <div
                            key={field.id}
                            style={{ fontSize: "13px", color: t.textSecondary, lineHeight: 1.45 }}
                          >
                            <strong style={{ color: t.textPrimary }}>{field.label}:</strong>{" "}
                            {formatRsvpAnswerForDisplay(field.fieldType, value, {
                              acceptedLabel: translate("termsAgreed"),
                            })}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
