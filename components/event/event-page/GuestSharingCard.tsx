"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";

import { Check, Megaphone, Copy, QrCode } from "lucide-react";
import type { EventData } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { ShareQrModal } from "./ShareQrModal";

export function GuestSharingCard({
  event,
  t,
  isHost,
}: {
  event: EventData;
  t: ResolvedTheme;
  isHost: boolean;
}) {
  const translate = useTranslations("Ui.Event.GuestSharingCard");
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);

  if (isHost || !event.guestSharingEnabled || event.visibility === "PRIVATE") return null;

  return (
    <>
      <EventCard
        theme={t}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          marginBottom: "16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <Megaphone size={16} style={{ color: t.accent }} />
          <span style={{ fontWeight: 700, fontSize: "14px" }}>{translate("shareEvent")}</span>
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <Button
            theme={t}
            variant="secondary"
            onClick={() => {
              if (typeof navigator !== "undefined") {
                navigator.clipboard.writeText(window.location.origin + `/e/${event.slug}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }
            }}
            style={{ flex: 1 }}
          >
            {copied ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {copied ? translate("copied") : translate("copyLink")}
          </Button>
          <Button theme={t} variant="secondary" onClick={() => setShowQr(true)} style={{ flex: 1 }}>
            <QrCode size={16} aria-hidden="true" /> {translate("showQrCode")}
          </Button>
        </div>
      </EventCard>
      <ShareQrModal t={t} eventSlug={event.slug} open={showQr} onClose={() => setShowQr(false)} />
    </>
  );
}
