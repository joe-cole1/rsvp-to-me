"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { addWalkIn } from "@/app/actions/event";
import { Button } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Input } from "@/components/ui/Field";
import type { ResolvedTheme } from "@/lib/theme";

export type WalkInResult = Extract<Awaited<ReturnType<typeof addWalkIn>>, { success: true }>;

const EMPTY = { guestName: "", totalPartySize: 1, guestEmail: "", guestPhone: "" };

/** Stays mounted while closed, so Cancel keeps an unfinished walk-in. */
export function WalkInForm({
  t,
  open,
  eventId,
  channelConfig,
  onError,
  onAdded,
}: {
  t: ResolvedTheme;
  open: boolean;
  eventId: string;
  channelConfig: { email: boolean; sms: boolean };
  onError: (message: string | null) => void;
  onAdded: (result: WalkInResult) => void;
}) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const { runWithCaptcha } = useCaptcha();
  const [isPending, startTransition] = useTransition();
  const [draft, setDraft] = useState(EMPTY);

  if (!open) return null;

  const submit = () => {
    startTransition(async () => {
      onError(null);
      try {
        const result = await runWithCaptcha("walkin_create", (token) =>
          addWalkIn({ eventId, ...draft }, token)
        );
        if (!result.success) throw new Error(result.error);
        setDraft(EMPTY);
        onAdded(result);
      } catch (error) {
        onError(error instanceof Error ? error.message : translate("unableAddWalk"));
      }
    });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        gap: "8px",
        marginTop: "12px",
        paddingTop: "12px",
        borderTop: `1px solid ${t.cardBorder}`,
      }}
    >
      <Input
        theme={t}
        required
        maxLength={100}
        value={draft.guestName}
        onChange={(event) => setDraft({ ...draft, guestName: event.target.value })}
        placeholder={translate("guestName")}
        aria-label={translate("walkGuestName")}
      />
      <Input
        theme={t}
        required
        type="number"
        min={1}
        max={11}
        value={draft.totalPartySize}
        onChange={(event) => setDraft({ ...draft, totalPartySize: Number(event.target.value) })}
        aria-label={translate("totalPartySize")}
        title={translate("totalPartySize")}
      />
      {channelConfig.email && (
        <Input
          theme={t}
          type="email"
          maxLength={100}
          value={draft.guestEmail}
          onChange={(event) => setDraft({ ...draft, guestEmail: event.target.value })}
          placeholder={translate("emailOptional")}
          aria-label={translate("walkEmail")}
        />
      )}
      {channelConfig.sms && (
        <Input
          theme={t}
          type="tel"
          maxLength={30}
          value={draft.guestPhone}
          onChange={(event) => setDraft({ ...draft, guestPhone: event.target.value })}
          placeholder={translate("phoneOptional")}
          aria-label={translate("walkPhone")}
        />
      )}
      <Button
        theme={t}
        variant="primary"
        type="submit"
        disabled={isPending || !draft.guestName.trim()}
      >
        {isPending ? translate("adding") : translate("addCheck")}
      </Button>
    </form>
  );
}
