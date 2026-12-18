"use client";

import { useEffect, useRef, useState } from "react";
import { validateQuestionnaireFieldsClient, type StructuredAddress } from "@/lib/rsvp-fields";
import type { QuestionnaireField } from "./QuestionnaireFieldInput";

type Errors = Record<string, string>;

function without(errors: Errors, key: string): Errors {
  if (!errors[key]) return errors;
  const next = { ...errors };
  delete next[key];
  return next;
}

/**
 * Answers and errors of a questionnaire form, shared by the RSVP flow and the
 * info-only event page. Put `formRef` on the form: showing errors moves focus to the
 * first invalid control. `fieldErrors` may hold the caller's own fields too.
 */
export function useQuestionnaireState(initialAnswers: () => Record<string, string>) {
  const [answers, setAnswers] = useState(initialAnswers);
  const [fieldErrors, setFieldErrors] = useState<Errors>({});
  const [subFieldErrors, setSubFieldErrors] = useState<Errors>({});
  const formRef = useRef<HTMLFormElement>(null);
  const focusInvalid = useRef(false);

  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [fieldErrors, subFieldErrors]);

  /** Replaces the shown errors. Returns whether there were none. */
  const showErrors = (fields: Errors, subFields: Errors = {}) => {
    const valid = Object.keys(fields).length + Object.keys(subFields).length === 0;
    focusInvalid.current = !valid;
    setFieldErrors(fields);
    setSubFieldErrors(subFields);
    return valid;
  };

  const clearFieldError = (key: string) => setFieldErrors((prev) => without(prev, key));

  return {
    answers,
    setAnswers,
    fieldErrors,
    formRef,
    showErrors,
    clearFieldError,
    /** `translate` is the caller's namespace; both hold the same validation messages. */
    validate: (fields: QuestionnaireField[], translate: (key: string) => string) =>
      validateQuestionnaireFieldsClient(fields, answers, {
        questionnaireFieldRequired: translate("requiredFieldError"),
        questionnaireInvalidOption: translate("invalidOptionError"),
        invalidPhone: translate("invalidPhoneError"),
        addressIncomplete: translate("addressIncompleteError"),
        termsRequired: translate("termsRequiredError"),
      }),
    /** Everything QuestionnaireFieldInput needs to show and edit one question. */
    fieldProps: (field: QuestionnaireField) => ({
      field,
      value: answers[field.id] ?? "",
      onChange: (value: string) => {
        setAnswers((prev) => ({ ...prev, [field.id]: value }));
        clearFieldError(field.id);
      },
      error: fieldErrors[field.id],
      subFieldErrors,
      onClearSubFieldError: (part: keyof StructuredAddress) =>
        setSubFieldErrors((prev) => without(prev, `${field.id}:${part}`)),
    }),
  };
}

export type QuestionnaireState = ReturnType<typeof useQuestionnaireState>;
