"use client";

import { useTranslations } from "next-intl";
import { Button, buttonProps } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";

import { useEffect, useRef, useState, useTransition } from "react";
import { addRSVP, updateRSVP, updateRsvpAsHost } from "@/app/actions/event";
import type { ResolvedTheme } from "@/lib/theme";
import { EventAtmosphere } from "@/components/event/EventAtmosphere";
import type { EffectConfig } from "@/lib/effects";
import type { RsvpResponseStatus } from "./status";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { RsvpContactVerification } from "./RsvpContactVerification";
import { EventTitleBlock } from "@/components/event/event-page/EventTitleBlock";
import { isFieldVisibleForRsvpStatus } from "@/lib/rsvp-fields";
import { hasCountryCode, normalizePhone } from "@/lib/phone";
import type { RsvpContactReceipt } from "@/lib/rsvp-contact-proof";
import { RsvpClosedScreen, RsvpDoneScreen } from "./RsvpDoneScreen";
import { RsvpBody, RsvpFooter, RsvpHeader, rsvpPageStyle } from "./RsvpLayout";
import { RsvpStepDetails } from "./RsvpStepDetails";
import { RsvpStepQuestionnaire } from "./RsvpStepQuestionnaire";
import type { ExistingRsvp, RsvpDetails, RsvpEvent } from "./types";
import { useQuestionnaireState } from "./useQuestionnaireState";

/**
 * The RSVP flow: details, then the host's questions, then contact verification for a new
 * RSVP, then the done screen. It owns everything the guest typed, so moving between
 * screens never loses input.
 */
export function RsvpFlow({
  event,
  theme: t,
  effect = null,
  initialStatus,
  existingRsvp,
  returnPath,
  returnSection,
  channelConfig = { email: true, sms: true },
  organizerOverride = false,
  readOnlyReason,
}: {
  event: RsvpEvent;
  theme: ResolvedTheme;
  effect?: EffectConfig | null;
  initialStatus?: RsvpResponseStatus;
  existingRsvp?: ExistingRsvp;
  returnPath?: string;
  returnSection?: "potluck" | "polls";
  channelConfig?: { email: boolean; sms: boolean; signal?: boolean };
  organizerOverride?: boolean;
  readOnlyReason?: string;
}) {
  const translate = useTranslations("Ui.Rsvp.RsvpFlow");
  const common = useTranslations("Ui.Common");

  const isEdit = !!existingRsvp;
  // An invited guest answers for the first time through their edit link. Pin
  // that at mount: the post-submit refresh marks the RSVP responded, which must
  // not flip the done screen to "updated".
  const [firstResponse] = useState(isEdit && !organizerOverride && !existingRsvp?.responded);
  const showUpdateCopy = isEdit && !firstResponse;

  const [step, setStep] = useState(1);
  const [status, setStatus] = useState<RsvpResponseStatus>(
    initialStatus ?? existingRsvp?.status ?? "GOING"
  );
  const [details, setDetails] = useState<RsvpDetails>({
    name: existingRsvp?.guestName ?? "",
    email: "",
    signal: "",
    phone: "",
    note: existingRsvp?.note ?? "",
    plusOneNames:
      existingRsvp?.plusOneGuests
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((g) => g.name) ?? [],
  });
  const { name, email, signal, phone, note, plusOneNames } = details;
  const { answers, fieldErrors, formRef, showErrors, clearFieldError, validate, fieldProps } =
    useQuestionnaireState(() =>
      Object.fromEntries((existingRsvp?.answers ?? []).map((a) => [a.rsvpFieldId, a.value]))
    );
  const [done, setDone] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [contactProofs, setContactProofs] = useState<{
    key: string;
    proofs: RsvpContactReceipt[];
  } | null>(null);
  const contacts = [
    ...(email.trim()
      ? [{ channel: "email" as const, destination: email.trim().toLowerCase() }]
      : []),
    ...(signal.trim() ? [{ channel: "signal" as const, destination: normalizePhone(signal) }] : []),
    ...(phone.trim() ? [{ channel: "sms" as const, destination: normalizePhone(phone) }] : []),
  ];
  const contactKey = JSON.stringify([event.id, contacts]);
  const verified = contactProofs?.key === contactKey;

  // After a create, the Server Action's automatic page refresh re-requests the
  // RSC payload with the new ?token= URL, so `existingRsvp` arrives on the next
  // render and flips `isEdit` while the success screen is showing. This flag
  // pins the "You're in!" heading for the RSVP created in this mount.
  const [justCreated, setJustCreated] = useState(false);
  const [savedEditToken, setSavedEditToken] = useState(existingRsvp?.editToken ?? "");
  const errorRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const { runWithCaptcha } = useCaptcha();
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const visibleFields = event.rsvpFields.filter((f) => isFieldVisibleForRsvpStatus(f, status));
  const hasQuestionnaire = visibleFields.length > 0;
  const eventHref = `/e/${event.slug}${savedEditToken ? `?token=${savedEditToken}` : ""}`;

  const validateDetails = () => {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = translate("nameRequiredError");
    const emailInput = formRef.current?.elements.namedItem("email") as HTMLInputElement | null;
    if (email.trim() && emailInput && !emailInput.validity.valid)
      errors.email = translate("emailInvalidError");
    if (signal.trim() && !hasCountryCode(signal)) errors.signal = common("phoneCountryCode");
    if (phone.trim() && !hasCountryCode(phone)) errors.phone = common("phoneCountryCode");
    if (status === "GOING" && event.plusOneNamesRequired) {
      plusOneNames.forEach((value, i) => {
        if (!value.trim()) errors[`guest-${i}`] = translate("requiredFieldError");
      });
    }
    return showErrors(errors);
  };

  const handleContinue = () => {
    setError(null);
    if (!validateDetails()) return;
    if (hasQuestionnaire) setStep(2);
    else submit();
  };

  const backToDetails = () => {
    showErrors({});
    setError(null);
    setStep(1);
  };

  const submit = () => {
    if (step === 2) {
      const validation = validate(visibleFields, translate);
      if (!showErrors(validation.fieldErrors, validation.subFieldErrors)) return;
    }
    if (!isEdit && contacts.length && !verified) {
      setVerifying(true);
      return;
    }
    startTransition(async () => {
      setError(null);
      const guests = status === "GOING" ? plusOneNames : [];
      const input = {
        guestName: name.trim(),
        status,
        plusOneCount: guests.length,
        plusOneGuestNames: guests.map(
          (n, i) => n.trim() || translate("unnamedGuest", { number: i + 1, name: name.trim() })
        ),
        note: note.trim() || undefined,
        answers,
      };
      try {
        if (existingRsvp) {
          const result = await runWithCaptcha("rsvp_edit", (token) =>
            organizerOverride
              ? updateRsvpAsHost(existingRsvp.id, input, token)
              : updateRSVP(existingRsvp.editToken, input, token)
          );
          if (!result.success) {
            setError(result.error ?? translate("somethingWentWrong"));
            return;
          }
        } else {
          const result = await runWithCaptcha("rsvp_create", (token) =>
            addRSVP(
              {
                ...input,
                eventId: event.id,
                guestEmail: email.trim() || undefined,
                guestSignal: normalizePhone(signal) || undefined,
                guestPhone: phone.trim() || undefined,
              },
              token,
              ...(contacts.length ? [contactProofs?.proofs] : [])
            )
          );
          if (!result.success) {
            if ("verificationRequired" in result && result.verificationRequired)
              setContactProofs(null);
            setError(result.error ?? translate("somethingWentWrong"));
            return;
          }
          setJustCreated(true);
          if (result.editToken) {
            setSavedEditToken(result.editToken);
            if (typeof window !== "undefined") {
              const url = new URL(window.location.href);
              url.searchParams.set("token", result.editToken);
              url.searchParams.delete("status");
              window.history.replaceState({}, "", url.toString());
            }
          }
        }
        setDone(true);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : translate("somethingWentWrong"));
      }
    });
  };

  if (readOnlyReason && existingRsvp) {
    return (
      <RsvpClosedScreen
        event={event}
        theme={t}
        effect={effect}
        rsvp={existingRsvp}
        reason={readOnlyReason}
      />
    );
  }

  if (done) {
    return (
      <RsvpDoneScreen
        event={event}
        theme={t}
        effect={effect}
        status={status}
        isUpdate={showUpdateCopy && !justCreated}
        editToken={savedEditToken}
        // Edit links reach guests through the contact on file (invitation or
        // confirmation), so only a contactless RSVP needs the copy-link fallback.
        contactOnFile={existingRsvp ? existingRsvp.hasContact : contacts.length > 0}
        organizerOverride={organizerOverride}
        returnPath={returnPath}
        returnSection={returnSection}
      />
    );
  }

  if (verifying && !isEdit) {
    return (
      <div style={rsvpPageStyle(t)}>
        <EventAtmosphere theme={t} effect={effect} />
        <RsvpHeader>
          <EventTitleBlock theme={t} title={event.title} />
        </RsvpHeader>
        <RsvpBody>
          <RsvpContactVerification
            eventId={event.id}
            contacts={contacts}
            theme={t}
            onBack={() => setVerifying(false)}
            onVerified={(proofs) => {
              setContactProofs({ key: contactKey, proofs });
              setStep(1);
              setVerifying(false);
            }}
          />
        </RsvpBody>
      </div>
    );
  }

  const errors = (
    <>
      {Object.keys(fieldErrors).length > 0 && (
        <InlineAlert theme={t}>{translate("checkFields")}</InlineAlert>
      )}
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <InlineAlert theme={t}>{error}</InlineAlert>
        </div>
      )}
    </>
  );
  const submitLabel = isPending
    ? "saving"
    : step === 1 && hasQuestionnaire
      ? "continue"
      : showUpdateCopy
        ? "updateRsvp"
        : step === 1
          ? "confirmRsvp"
          : "submit";

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (step === 1) handleContinue();
        else submit();
      }}
      style={rsvpPageStyle(t)}
    >
      <EventAtmosphere theme={t} effect={effect} />
      {step === 1 ? (
        <RsvpStepDetails
          event={event}
          theme={t}
          eventHref={eventHref}
          manageHref={
            existingRsvp && !organizerOverride
              ? `/e/${event.slug}/notifications?token=${existingRsvp.editToken}`
              : null
          }
          isUpdate={showUpdateCopy}
          askForContact={!isEdit}
          channelConfig={channelConfig}
          potluckBanner={returnSection === "potluck"}
          verified={!isEdit && verified}
          status={status}
          onStatusChange={setStatus}
          details={details}
          onChange={(patch) => setDetails((prev) => ({ ...prev, ...patch }))}
          fieldErrors={fieldErrors}
          clearFieldError={clearFieldError}
        >
          {errors}
        </RsvpStepDetails>
      ) : (
        <RsvpStepQuestionnaire
          fields={visibleFields}
          fieldProps={fieldProps}
          theme={t}
          onBack={backToDetails}
        >
          {errors}
        </RsvpStepQuestionnaire>
      )}
      {/* Shared by both steps, so focus stays on the submit button after Continue. */}
      <RsvpFooter theme={t}>
        {step === 1 ? (
          <a href={eventHref} {...buttonProps(t, { variant: "secondary" })}>
            {translate("cancel")}
          </a>
        ) : (
          <Button theme={t} variant="secondary" type="button" onClick={backToDetails}>
            {translate("back")}
          </Button>
        )}
        <Button theme={t} variant="primary" type="submit" disabled={isPending}>
          {translate(submitLabel)}
        </Button>
      </RsvpFooter>
    </form>
  );
}
