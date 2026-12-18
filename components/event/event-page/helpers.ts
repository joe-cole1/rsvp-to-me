import {
  MapPin,
  Shirt,
  UtensilsCrossed,
  ParkingCircle,
  Link2,
  FileText,
  Info,
  Music,
  Gift,
  Bed,
  Calendar,
  Sparkles,
  Camera,
  Phone,
  DollarSign,
} from "lucide-react";
import type { EventData } from "./types";

// ── Helpers ────────────────────────────────────────────────────────────────────

export function formatDate(d: Date, tz: string, locale: string = "en-US") {
  return new Date(d).toLocaleDateString(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: tz,
  });
}
export function formatTime(d: Date, tz: string, locale: string = "en-US") {
  return new Date(d).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: tz,
    timeZoneName: "short",
  });
}
export function timeAgo(d: Date, locale: string = "en-US") {
  const seconds = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  if (seconds < 60) return format.format(0, "second");
  if (seconds < 3600) return format.format(-Math.floor(seconds / 60), "minute");
  if (seconds < 86400) return format.format(-Math.floor(seconds / 3600), "hour");
  return format.format(-Math.floor(seconds / 86400), "day");
}

// Convert a UTC Date to a "YYYY-MM-DDTHH:MM" string in the given timezone
export function toDateTimeLocal(d: Date, tz: string): string {
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(d))) {
    parts[p.type] = p.value;
  }
  const h = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${h}:${parts.minute}`;
}

export const ICON_SET: { key: string; icon: React.ElementType }[] = [
  { key: "shirt", icon: Shirt },
  { key: "utensils", icon: UtensilsCrossed },
  { key: "parking", icon: ParkingCircle },
  { key: "link", icon: Link2 },
  { key: "info", icon: Info },
  { key: "music", icon: Music },
  { key: "gift", icon: Gift },
  { key: "bed", icon: Bed },
  { key: "mappin", icon: MapPin },
  { key: "calendar", icon: Calendar },
  { key: "sparkles", icon: Sparkles },
  { key: "filetext", icon: FileText },
  { key: "camera", icon: Camera },
  { key: "phone", icon: Phone },
  { key: "zelle", icon: DollarSign },
  { key: "venmo", icon: DollarSign },
];

export const PRESET_CHIPS = [
  { key: "link", icon: Link2 },
  { key: "gift", icon: Gift },
  { key: "shirt", icon: Shirt },
  { key: "utensils", icon: UtensilsCrossed },
  { key: "parking", icon: ParkingCircle },
  { key: "bed", icon: Bed },
  { key: "info", icon: Info },
  { key: "zelle", icon: DollarSign },
  { key: "venmo", icon: DollarSign },
];

// Maps legacy enum type values to new icon keys
const LEGACY_ICON_MAP: Record<string, string> = {
  DRESS_CODE: "shirt",
  FOOD: "utensils",
  PARKING: "parking",
  LINK: "link",
  CUSTOM: "filetext",
};

export function resolveIconKey(stored: string): string {
  return LEGACY_ICON_MAP[stored] ?? stored;
}

export function getIconItem(stored: string) {
  const key = resolveIconKey(stored);
  return ICON_SET.find((i) => i.key === key) ?? ICON_SET.find((i) => i.key === "filetext")!;
}

export function buildMapUrl(address: string) {
  const encoded = encodeURIComponent(address);
  if (typeof navigator !== "undefined" && /iPhone|iPad|iPod|Mac/.test(navigator.userAgent)) {
    return `https://maps.apple.com/?q=${encoded}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encoded}`;
}

/** Adds the activity row an action reports, if any, to the top of the feed. */
export function withActivity(
  event: EventData,
  activity: EventData["activityEvents"][number] | null | undefined
): EventData {
  return activity ? { ...event, activityEvents: [activity, ...event.activityEvents] } : event;
}
