"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import type { ResolvedTheme } from "@/lib/theme";
import { QuestionnaireFieldInput, type QuestionnaireField } from "./QuestionnaireFieldInput";
import { RsvpBody, RsvpHeader } from "./RsvpLayout";
import type { QuestionnaireState } from "./useQuestionnaireState";

/** Step 2: the host's questions. `children` are the form's error messages. */
export function RsvpStepQuestionnaire({
  fields,
  fieldProps,
  theme: t,
  onBack,
  children,
}: {
  fields: QuestionnaireField[];
  fieldProps: QuestionnaireState["fieldProps"];
  theme: ResolvedTheme;
  onBack: () => void;
  children: ReactNode;
}) {
  const translate = useTranslations("Ui.Rsvp.RsvpFlow");

  return (
    <>
      <RsvpHeader>
        <p style={{ margin: 0, padding: "12px 0", fontSize: "14px" }}>
          <Button theme={t} variant="link" onGround type="button" onClick={onBack}>
            {translate("back")}
          </Button>
        </p>
        <div style={{ marginBottom: "8px" }}>
          <h1 style={{ fontSize: "20px", fontWeight: 800, margin: "0 0 4px" }}>
            {translate("questionsHost")}
          </h1>
          <p style={{ color: t.textMuted, fontSize: "13px", margin: 0 }}>
            {translate("onlyHostCanSeeAnswers")}
          </p>
        </div>
      </RsvpHeader>
      <RsvpBody>
        {fields.map((field) => (
          <div key={field.id} style={{ marginBottom: "20px" }}>
            <QuestionnaireFieldInput {...fieldProps(field)} theme={t} idPrefix="question" />
          </div>
        ))}
        {children}
      </RsvpBody>
    </>
  );
}
