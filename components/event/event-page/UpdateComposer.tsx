"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { addEventUpdate } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button } from "@/components/ui/Button";
import { Check, Textarea } from "@/components/ui/Field";
import type { NotificationFeedback } from "@/lib/notifications/types";
import type { ResolvedTheme } from "@/lib/theme";
import { NotificationDeliveryFeedback } from "./NotificationDeliveryFeedback";
import type { EventData } from "./types";

/** The host's "Post an Update" box at the top of the activity card. */
export function UpdateComposer({
  eventId,
  canNotifyGuests,
  t,
  onPosted,
}: {
  eventId: string;
  canNotifyGuests: boolean;
  t: ResolvedTheme;
  onPosted: (update: EventData["updates"][number]) => void;
}) {
  const translate = useTranslations("Ui.Event.ActivityFeed");
  const { runWithCaptcha } = useCaptcha();
  const [draft, setDraft] = useState("");
  const [notifyGuests, setNotifyGuests] = useState(canNotifyGuests);
  const [isPosting, setIsPosting] = useState(false);
  const [feedback, setFeedback] = useState<NotificationFeedback>(null);

  const post = async () => {
    const body = draft.trim();
    if (!body || isPosting) return;
    setIsPosting(true);
    setFeedback(null);
    const requestedNotify = canNotifyGuests ? notifyGuests : false;
    try {
      const result = await runWithCaptcha("event_update", (token) =>
        addEventUpdate(eventId, body, requestedNotify, token)
      );
      if (result.success) {
        setFeedback(result.notifications);
        onPosted({
          id: result.id!,
          body,
          notifyGuests: result.notifyGuests ?? requestedNotify,
          createdAt: result.createdAt!,
        });
        setDraft("");
      }
    } finally {
      setIsPosting(false);
    }
  };

  return (
    <div
      style={{
        background: `rgba(${t.accentRgb}, 0.07)`,
        border: `1px solid rgba(${t.accentRgb}, 0.18)`,
        borderRadius: "12px",
        padding: "12px",
        marginBottom: "12px",
      }}
    >
      <div
        style={{
          fontWeight: 700,
          fontSize: "12px",
          color: t.accentText,
          textTransform: "none",
          letterSpacing: "0.02em",
          marginBottom: "8px",
        }}
      >
        {translate("postUpdate")}
      </div>
      <Textarea
        theme={t}
        style={{ resize: "none", marginBottom: "8px" }}
        rows={3}
        aria-label={translate("postUpdate")}
        placeholder={translate("changedStartTimeNewLocationWhat")}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: canNotifyGuests ? "space-between" : "flex-end",
          gap: "10px",
        }}
      >
        {canNotifyGuests && (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "13px",
              color: t.textSecondary,
              cursor: "pointer",
            }}
          >
            <Check
              theme={t}
              checked={notifyGuests}
              onChange={(e) => setNotifyGuests(e.target.checked)}
            />
            {translate("notifyGuestsUpdate")}
          </label>
        )}
        <Button theme={t} variant="primary" onClick={post} disabled={!draft.trim() || isPosting}>
          {isPosting ? translate("posting") : translate("post")}
        </Button>
      </div>
      <NotificationDeliveryFeedback feedback={feedback} />
    </div>
  );
}
