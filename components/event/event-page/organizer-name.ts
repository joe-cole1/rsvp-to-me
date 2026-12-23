import { useTranslations } from "next-intl";
import { publicName } from "@/lib/public-name";
import type { EventData } from "./types";

/** The host's name on the event page. Never empty: a host may have neither a name nor an address. */
export function useOrganizerName(event: Pick<EventData, "hostDisplayName" | "host">): string {
  const names = useTranslations("Ui.Dashboard");
  return event.hostDisplayName || publicName(event.host, names("hostFallback"));
}
