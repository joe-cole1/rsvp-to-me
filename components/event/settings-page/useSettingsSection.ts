import { useEffect, useState } from "react";
import type { SettingsSection } from "./types";

/** The sections `?section=` can open on load and through the browser's history. */
const URL_SECTIONS: readonly SettingsSection[] = [
  "theme",
  "hosts",
  "rsvp",
  "questionnaire",
  "privacy",
  "reminders",
  "polls",
  "potluck",
  "language",
];

function sectionFromUrl(): SettingsSection | null {
  const name = new URLSearchParams(window.location.search).get("section");
  return URL_SECTIONS.find((section) => section === name) ?? null;
}

/** The open settings section, kept in the URL so the browser's Back button closes it. */
export function useSettingsSection() {
  const [activeSection, setActiveSection] = useState<SettingsSection | null>(null);

  useEffect(() => {
    const initialSection = sectionFromUrl();
    if (initialSection) setTimeout(() => setActiveSection(initialSection), 0);

    const handlePopState = () => setActiveSection(sectionFromUrl());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const openSection = (section: SettingsSection) => {
    const url = new URL(window.location.href);
    url.searchParams.set("section", section);
    window.history.pushState({ section }, "", url.toString());
    setActiveSection(section);
  };

  const closeSection = () => {
    if (window.history.state && window.history.state.section) {
      window.history.back();
    } else {
      const url = new URL(window.location.href);
      url.searchParams.delete("section");
      window.history.replaceState(null, "", url.toString());
      setActiveSection(null);
    }
  };

  return { activeSection, openSection, closeSection };
}
