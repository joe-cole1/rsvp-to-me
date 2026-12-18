"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { previewGuestInvitations, sendGuestInvitations } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import type { InvitedGuest } from "./types";

/** Resends one listed guest's invitation, and reports what happened in `message`. */
export function useResendInvite(eventId: string) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const { runWithCaptcha } = useCaptcha();
  const [, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const send = async (guest: InvitedGuest) => {
    const {
      recipients: [current],
    } = await previewGuestInvitations(eventId, [{ contact: guest.sentTo }]);
    // This card is the host's review. A reply, rename, or record conflict since the
    // list loaded must be reviewed again rather than resent under stale assumptions.
    if (current.disposition === "conflict") return translate("resendConflict");
    // A reload can leave this card unanswered while the guest's record has a
    // reply, so point to the reviewed flow that can resend to them on purpose.
    if (current.disposition === "responded") return translate("resendResponded");
    if (
      current.disposition !== "invited" ||
      (guest.guestName !== undefined && current.guestName !== guest.guestName)
    )
      return translate("resendReviewChanged");
    // The server re-checks this expectation under the invitation lock before sending.
    const {
      results: [result],
    } = await runWithCaptcha("host_invite", (token) =>
      sendGuestInvitations(
        eventId,
        [
          {
            contact: current.contact,
            expectedDisposition: "invited",
            expectedGuestName: current.guestName,
          },
        ],
        token
      )
    );
    return result?.status === "sent"
      ? translate("inviteResent", { destination: guest.sentTo })
      : (result?.error ?? translate("unableResendInvite"));
  };

  const resend = (guest: InvitedGuest) => {
    setMessage(null);
    setPendingId(guest.id);
    startTransition(async () => {
      try {
        setMessage(await send(guest));
      } catch (error) {
        setMessage(error instanceof Error ? error.message : translate("unableResendInvite"));
      } finally {
        setPendingId(null);
      }
    });
  };

  return { message, pendingId, resend };
}
