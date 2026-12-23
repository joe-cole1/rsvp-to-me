"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button, buttonProps } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import type { ResolvedTheme } from "@/lib/theme";
import type { VerifiableChannel } from "@/lib/notifications/preferences";
import type { ManagementData, ManagementScope } from "@/lib/notifications/manage";
import { beginNotificationProof, completeNotificationProof } from "@/app/actions/notifications";
import { actionFailure } from "./action-error";

/**
 * Proves a destination with a one-time code: enter it, then enter the code. Verification never
 * changes consent: it only adds or replaces an address (a reusable profile address, or this
 * event's contact). The parent decides when the form is open, and passes back the error it
 * was given through `onError` so it shows directly above the buttons.
 */
export function DestinationVerifier({
  scope,
  channel,
  theme,
  telegramBotUsername,
  onVerified,
  onAttempt,
  onError,
  error,
  onCancel,
}: {
  scope: ManagementScope;
  channel: VerifiableChannel;
  theme: ResolvedTheme;
  telegramBotUsername?: string | null;
  onVerified: (data: ManagementData) => void;
  onAttempt: () => void;
  onError: (message: string, code?: string) => void;
  error: ReactNode;
  onCancel: () => void;
}) {
  const t = useTranslations("Ui.Notifications");
  const { runWithCaptcha } = useCaptcha();
  const [destination, setDestination] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [pending, startTransition] = useTransition();
  const failed = (error: unknown) => {
    const { code: failure } = actionFailure(error);
    onError(t(`errors.${failure}`), failure);
  };
  const cancel = (
    <Button theme={theme} variant="secondary" type="button" onClick={onCancel}>
      {t("cancel")}
    </Button>
  );

  if (!challengeId)
    return (
      <>
        <DestinationInput
          {...{ channel, theme, telegramBotUsername, destination, setDestination }}
        />
        {error}
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <Button
            theme={theme}
            variant="primary"
            type="button"
            disabled={pending || !destination.trim()}
            onClick={() => {
              onAttempt();
              startTransition(async () => {
                try {
                  const result = await runWithCaptcha("profile_edit", (token) =>
                    beginNotificationProof(scope, { channel, destination }, token)
                  );
                  if (result.success) setChallengeId(result.data.challengeId);
                  else onError(result.error, result.code);
                } catch (error) {
                  failed(error);
                }
              });
            }}
          >
            {pending ? t("saving") : t("sendCode")}
          </Button>
          {cancel}
        </div>
      </>
    );
  return (
    <>
      <Field theme={theme} label={t("code")} hint={t("codeHint")}>
        <Input
          theme={theme}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
        />
      </Field>
      {error}
      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
        <Button
          theme={theme}
          variant="primary"
          type="button"
          disabled={pending || !/^\d{8}$/.test(code)}
          onClick={() => {
            onAttempt();
            startTransition(async () => {
              try {
                const result = await completeNotificationProof(scope, { challengeId, code });
                if (result.success) onVerified(result.data);
                else onError(result.error, result.code);
              } catch (error) {
                failed(error);
              }
            });
          }}
        >
          {pending ? t("saving") : t("verify")}
        </Button>
        {cancel}
      </div>
    </>
  );
}

export function DestinationInput({
  channel,
  theme,
  telegramBotUsername,
  destination,
  setDestination,
}: {
  channel: VerifiableChannel;
  theme: ResolvedTheme;
  telegramBotUsername?: string | null;
  destination: string;
  setDestination: (value: string) => void;
}) {
  const t = useTranslations("Ui.Notifications");
  const isEmail = channel === "email",
    isTelegram = channel === "telegram";
  return (
    <>
      {" "}
      {isTelegram && (
        <p
          style={{
            margin: 0,
            fontSize: "13px",
            lineHeight: "19px",
            color: theme.textSecondary,
          }}
        >
          {t("telegramStartHint")}{" "}
          {telegramBotUsername && (
            <a
              href={`https://t.me/${encodeURIComponent(telegramBotUsername)}`}
              target="_blank"
              rel="noopener noreferrer"
              {...buttonProps(theme, { variant: "link" })}
            >
              {t("telegramOpenBot", { username: telegramBotUsername })}
            </a>
          )}
        </p>
      )}
      <Field
        theme={theme}
        label={t(
          isEmail
            ? "newEmail"
            : isTelegram
              ? "newTelegram"
              : channel === "signal"
                ? "newSignal"
                : "newPhone"
        )}
        hint={isTelegram ? t("telegramChatIdHint") : t("sendHint")}
      >
        <Input
          theme={theme}
          type={isEmail ? "email" : isTelegram ? "text" : "tel"}
          inputMode={isTelegram ? "numeric" : undefined}
          autoComplete={isEmail ? "email" : isTelegram ? "off" : "tel"}
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
          placeholder={isEmail ? "you@example.com" : isTelegram ? "123456789" : "+15551234567"}
        />
      </Field>
    </>
  );
}
