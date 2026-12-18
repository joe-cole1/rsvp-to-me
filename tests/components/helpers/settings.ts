import { vi } from "vitest";
import type { usePollsEditor } from "@/components/event/settings-page/PollsPanel";
import type { SettingsForm, SettingsValues } from "@/components/event/settings-page/settings-form";
import type { ThemeDraft, useThemeEditor } from "@/components/event/settings-page/ThemePanel";
import type { PollEntry } from "@/components/event/settings-page/types";
import { guestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";

// Stand-ins for what SettingsPage hands its panels, to render one panel on its own.

export const CONFETTI: ThemeDraft["effect"] = {
  effectId: "confetti",
  effectIconIds: [],
  effectDensity: "medium",
  effectSpeed: "medium",
  effectSize: 3,
  effectMovement: null,
};

type ThemeEditor = ReturnType<typeof useThemeEditor>;

/** `change` shows and saves a patch of the theme; `preview` only shows it. */
export function themeEditor(
  draft: Partial<ThemeDraft> = {},
  overrides: Partial<Pick<ThemeEditor, "change" | "preview" | "customizeOpen">> = {}
): Omit<ThemeEditor, "resolved" | "activeEffect"> {
  return {
    draft: {
      base: "DARK",
      gradientFrom: "#7c3aed",
      gradientTo: "#1e40af",
      accent: "#a855f7",
      cardOpacity: 0.85,
      presetId: null,
      fontId: "playfair",
      effect: CONFETTI,
      ...draft,
    },
    change: vi.fn(),
    preview: vi.fn(),
    libraryIcons: {},
    rememberLibraryIcons: vi.fn(),
    search: "",
    setSearch: vi.fn(),
    filter: "all",
    setFilter: vi.fn(),
    customizeOpen: false,
    setCustomizeOpen: vi.fn(),
    ...overrides,
  };
}

export const settingsValues: SettingsValues = {
  ...guestRsvpDisplayFields(),
  rsvpEnabled: true,
  plusOneAllowed: false,
  plusOneMax: 0,
  plusOneNamesRequired: false,
  approvalRequired: false,
  maybeEnabled: true,
  guestsCanInvite: false,
  allowEditAfterDeadline: false,
  hostAlertsEnabled: true,
  commentsEnabled: true,
  guestSharingEnabled: true,
  guestListVis: "ALL",
  showTimestamps: true,
  visibility: "PRIVATE",
  capacity: "",
  rsvpDeadline: "",
  hostDisplayName: "",
  password: "",
  hasPassword: false,
};

export function settingsForm(
  settings: Partial<SettingsValues> = {},
  actions: Partial<Omit<SettingsForm, "settings">> = {}
): SettingsForm {
  return {
    settings: { ...settingsValues, ...settings },
    patchSettings: vi.fn(),
    triggerSaveSettings: vi.fn(),
    ...actions,
  };
}

type PollsEditor = ReturnType<typeof usePollsEditor>;

export function pollsEditor(polls: PollEntry[], overrides: Partial<PollsEditor> = {}): PollsEditor {
  return {
    polls,
    newPoll: {
      question: "",
      options: ["", ""],
      multiChoice: false,
      allowGuestsToAdd: false,
      hideVoters: false,
      requireRsvp: true,
    },
    editNewPoll: vi.fn(),
    optionDrafts: {},
    setOptionDraft: vi.fn(),
    handleAddPoll: vi.fn(),
    handleDeletePoll: vi.fn(),
    handleUpdatePollSettings: vi.fn(),
    handleAddPollOption: vi.fn(),
    handleDeletePollOption: vi.fn(),
    ...overrides,
  };
}
