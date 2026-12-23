"use client";

import { safeUploadPath } from "@/lib/upload-path";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";

import { useEffect, useRef, useState, useTransition } from "react";
import { removeCoverImage, saveCoverImage, saveEventField } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { CAPTCHA_RESPONSE_FIELD } from "@/lib/captcha-types";
import { compressImage } from "@/lib/client-image";
import NextImage from "@/components/ui/UploadedImage";
import { FileText, Pencil, Settings } from "lucide-react";
import { InlineEdit } from "./InlineEdit";
import { DateEdit } from "./DateEdit";
import { LocationEdit } from "./LocationEdit";
import type { EventData, RenderAvatar, SetEvent } from "./types";
import { publicName } from "@/lib/public-name";
import { useOrganizerName } from "./organizer-name";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { heroTitleStyle } from "./EventTitleBlock";

export function EventHero({
  event,
  setEvent,
  renderAvatar,
  t,
  isHost,
  coverUploadEnabled,
}: {
  event: EventData;
  setEvent: SetEvent;
  renderAvatar: RenderAvatar;
  t: ResolvedTheme;
  isHost: boolean;
  coverUploadEnabled: boolean;
}) {
  const translate = useTranslations("Ui.Event.EventHero");
  const pageText = useTranslations("Ui.Event.EventPage");
  const dashboardText = useTranslations("Ui.Dashboard");
  const organizerName = useOrganizerName(event);
  const cohostName = ({ displayName, user }: EventData["coHosts"][number]) =>
    displayName || publicName(user, dashboardText("cohostFallback"));
  const { runWithCaptcha } = useCaptcha();
  const titleRef = useRef<HTMLSpanElement>(null);
  const detailsRef = useRef<HTMLSpanElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isPending, startTransition] = useTransition();
  const [uploadStatus, setUploadStatus] = useState<"idle" | "compressing" | "uploading">("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);

  const save = (field: "title" | "description", value: string) => {
    startTransition(async () => {
      await runWithCaptcha("event_edit", (token) => saveEventField(event.id, field, value, token));
      setEvent((e) => ({ ...e, [field]: value }));
    });
  };

  const handleCoverRemove = () => {
    startTransition(async () => {
      await removeCoverImage(event.id);
      setEvent((e) => ({ ...e, theme: e.theme && { ...e.theme, coverImageUrl: null } }));
    });
  };

  const handleCoverUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    try {
      setUploadStatus("compressing");
      const compressed = await compressImage(file, { maxWidth: 1600, maxHeight: 900 });
      setUploadStatus("uploading");
      const form = new FormData();
      form.append("file", compressed);
      const res = await runWithCaptcha("image_upload", (token) => {
        if (token) form.set(CAPTCHA_RESPONSE_FIELD, token);
        return fetch("/api/upload", { method: "POST", body: form });
      });
      const result = (await res.json()) as { url?: string; code?: string };
      if (!res.ok) {
        setUploadError(
          pageText(
            result.code === "UPLOAD_QUOTA_EXCEEDED" ? "uploadQuotaExceeded" : "coverUploadFailed"
          )
        );
        return;
      }
      const url = result.url;
      if (!url) throw new Error("Missing upload URL");
      await runWithCaptcha("image_assign", (token) => saveCoverImage(event.id, url, token));
      setEvent((e) => ({
        ...e,
        theme: {
          ...(e.theme ?? {
            baseTheme: "DARK",
            gradientFrom: "#7c3aed",
            gradientTo: "#1e40af",
            accentColor: "#a855f7",
          }),
          coverImageUrl: url,
        },
      }));
    } catch {
      setUploadError(pageText("coverUploadFailed"));
    } finally {
      setUploadStatus("idle");
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [showHostsPopup, setShowHostsPopup] = useState(false);

  useEffect(() => {
    if (!showHostsPopup) return;
    const handleOutsideClick = () => {
      setShowHostsPopup(false);
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowHostsPopup(false);
    };
    window.addEventListener("click", handleOutsideClick);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("click", handleOutsideClick);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [showHostsPopup]);

  const coverImageUrl = safeUploadPath(event.theme?.coverImageUrl);
  useEffect(() => {
    if (coverImageUrl) {
      const img = new Image();
      img.src = coverImageUrl;
      img.onload = () => {
        setAspectRatio(img.naturalWidth / img.naturalHeight);
      };
      img.onerror = () => {
        setAspectRatio(null);
      };
    } else {
      Promise.resolve().then(() => {
        setAspectRatio(null);
      });
    }
  }, [coverImageUrl]);

  const hasCover = !!coverImageUrl;
  const containerHeight = hasCover ? (aspectRatio ? "auto" : "260px") : "260px";
  const containerAspectRatio = hasCover && aspectRatio ? `${aspectRatio}` : undefined;
  const containerMinHeight = hasCover ? "200px" : "260px";
  const containerMaxHeight = hasCover ? "450px" : "260px";

  return (
    <>
      {/* ── Title ── */}
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "flex-start",
          marginBottom: "8px",
          position: "relative",
          // Keep a long title clear of the Edit title button, and still centered.
          paddingInline: isHost ? "44px" : undefined,
        }}
      >
        <h1 style={heroTitleStyle(t)}>
          <InlineEdit
            outerRef={titleRef}
            value={event.title}
            onSave={(v) => save("title", v)}
            placeholder={translate("eventTitle")}
            style={{
              fontSize: "36px",
              fontWeight: 900,
              letterSpacing: "-0.02em",
              fontFamily: t.headingFont,
              textAlign: "center",
            }}
            isHost={isHost}
            label={translate("eventTitle")}
            focusColor={t.accent}
          />
        </h1>
        {isHost && (
          <Button
            theme={t}
            variant="icon"
            onGround
            type="button"
            aria-label={translate("editTitle")}
            onClick={() => titleRef.current?.click()}
            style={{ position: "absolute", right: 0, top: 0 }}
          >
            <Pencil size={14} aria-hidden="true" />
          </Button>
        )}
      </div>

      {/* ── Host byline ── */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "8px",
          marginBottom: "24px",
          color: t.heroTextSecondary,
          fontSize: "14px",
          textShadow: t.heroTextShadow,
        }}
      >
        {renderAvatar(organizerName, null, {
          width: "48px",
          height: "48px",
          minWidth: "48px",
          fontSize: "18px",
        })}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px" }}>
          <span>{translate("organizer", { name: organizerName })}</span>
          {event.coHosts && event.coHosts.length === 1 && (
            <span>
              {" + "}
              {cohostName(event.coHosts[0])}
            </span>
          )}
          {event.coHosts && event.coHosts.length > 1 && (
            <span style={{ position: "relative" }}>
              {" + "}
              <Button
                theme={t}
                variant="link"
                onGround
                type="button"
                style={{ display: "inline-flex", minHeight: "40px", alignItems: "center" }}
                aria-expanded={showHostsPopup}
                aria-controls="event-cohosts-list"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowHostsPopup(!showHostsPopup);
                }}
              >
                {event.coHosts.length} {translate("others")}
              </Button>
              {showHostsPopup && (
                <div
                  id="event-cohosts-list"
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: "absolute",
                    top: "100%",
                    left: "50%",
                    transform: "translateX(-50%)",
                    marginTop: "8px",
                    backgroundColor: "rgba(20, 20, 25, 0.95)",
                    backdropFilter: "blur(14px)",
                    WebkitBackdropFilter: "blur(14px)",
                    border: "1px solid rgba(255, 255, 255, 0.08)",
                    borderRadius: "10px",
                    padding: "12px",
                    boxShadow: "0 10px 30px rgba(0, 0, 0, 0.5)",
                    zIndex: 50,
                    width: "max-content",
                    minWidth: "160px",
                    maxWidth: "240px",
                    textAlign: "left",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div
                    style={{
                      fontSize: "11px",
                      fontWeight: 700,
                      color: "rgba(255, 255, 255, 0.4)",
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
                      paddingBottom: "4px",
                      marginBottom: "2px",
                    }}
                  >
                    {translate("coHosts")}
                  </div>
                  {event.coHosts.map((ch) => {
                    const name = cohostName(ch);
                    return (
                      <div
                        key={ch.id}
                        style={{
                          fontSize: "13px",
                          color: "#ffffff",
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                        }}
                      >
                        <div
                          style={{
                            width: "20px",
                            height: "20px",
                            borderRadius: "50%",
                            backgroundColor: t.accent,
                            color: "#ffffff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: "10px",
                            fontWeight: 700,
                            flexShrink: 0,
                          }}
                        >
                          {name[0].toUpperCase()}
                        </div>
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {name}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </span>
          )}
          {isHost && (
            <a
              href={`/e/${event.slug}/settings?section=hosts`}
              style={{
                marginLeft: "4px",
                color: t.heroTextMuted,
                display: "inline-flex",
                alignItems: "center",
              }}
              title={translate("hostSettings")}
            >
              <Settings size={13} />
            </a>
          )}
        </div>
      </div>

      {/* ── Cover image ── */}
      {(coverImageUrl || isHost) && (
        <div
          style={{
            background: coverImageUrl
              ? "transparent"
              : `linear-gradient(135deg, ${t.accent} 0%, #ec4899 100%)`,
            width: "100%",
            height: containerHeight,
            aspectRatio: containerAspectRatio,
            minHeight: containerMinHeight,
            maxHeight: containerMaxHeight,
            borderRadius: "20px",
            marginBottom: "32px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            overflow: "hidden",
            boxShadow:
              t.pageDecoration === "dark-orbs"
                ? `0 0 60px ${t.accentBg}`
                : t.pageDecoration === "soft-blobs"
                  ? "0 20px 60px rgba(0,0,0,0.08)"
                  : "none",
          }}
        >
          {coverImageUrl && (
            <NextImage
              src={coverImageUrl}
              alt={translate("coverAlt", { title: event.title })}
              fill
              priority
              sizes="(max-width: 600px) calc(100vw - 32px), 568px"
              style={{ objectFit: "cover" }}
            />
          )}
          {!coverImageUrl && <span style={{ fontSize: "72px" }}>🎉</span>}
          {isHost && coverUploadEnabled && (
            <div
              style={{
                position: "absolute",
                top: "12px",
                right: "12px",
                display: "flex",
                gap: "6px",
                zIndex: 1,
              }}
            >
              <Button
                theme={t}
                variant="overlay"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadStatus !== "idle"}
              >
                {uploadStatus === "compressing"
                  ? translate("compressing")
                  : uploadStatus === "uploading"
                    ? translate("uploading")
                    : translate("cover")}
              </Button>
              {coverImageUrl && (
                <Button
                  theme={t}
                  variant="overlay"
                  size="sm"
                  onClick={handleCoverRemove}
                  disabled={isPending}
                >
                  {translate("remove")}
                </Button>
              )}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => handleCoverUpload(e.target.files?.[0])}
          />
        </div>
      )}

      {isHost && uploadError && (
        <EventCard theme={t}>
          <InlineAlert theme={t} style={{ marginBottom: 0 }}>
            {uploadError}
          </InlineAlert>
        </EventCard>
      )}

      {/* ── Date badges (inline editable for host) ── */}
      <DateEdit
        startAt={event.startAt}
        endAt={event.endAt}
        timezone={event.timezone}
        eventId={event.id}
        isHost={isHost}
        theme={t}
        onSave={(start, end) => setEvent((e) => ({ ...e, startAt: start, endAt: end }))}
        eventTitle={event.title}
        eventDescription={event.description}
        locationName={event.locationName}
        virtualUrl={event.virtualUrl}
      />

      {/* ── Location ── */}
      <LocationEdit
        eventId={event.id}
        locationType={event.locationType}
        locationName={event.locationName}
        locationAddress={event.locationAddress}
        virtualUrl={event.virtualUrl}
        isHost={isHost}
        theme={t}
        onSave={(data) => setEvent((e) => ({ ...e, ...data }))}
      />

      {/* ── Description ── */}
      <EventCard theme={t} aria-labelledby="event-description-heading">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "16px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <FileText size={16} style={{ color: t.accent }} />
            <h2
              id="event-description-heading"
              style={{ margin: 0, fontSize: "16px", fontWeight: 700 }}
            >
              {translate("description")}
            </h2>
          </div>
          {isHost && (
            <Button
              theme={t}
              variant="icon"
              type="button"
              aria-label={translate("editDescription")}
              onClick={() => detailsRef.current?.click()}
            >
              <Pencil size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
        <InlineEdit
          outerRef={detailsRef}
          value={event.description ?? ""}
          onSave={(v) => save("description", v)}
          placeholder={translate("addDescription")}
          label={translate("description")}
          focusColor={t.accent}
          multiline
          style={{
            color: t.textSecondary,
            lineHeight: "1.7",
            fontSize: "16px",
            whiteSpace: "pre-wrap",
            display: "block",
          }}
          isHost={isHost}
        />
      </EventCard>
    </>
  );
}
