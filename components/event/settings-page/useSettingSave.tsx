"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import type { ResolvedTheme } from "@/lib/theme";
import { InlineAlert } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import type { PlainSettings, SettingsForm } from "./settings-form";
import type { SaveOutcome, SettingsOverrides } from "./types";

type Change = {
  /** Show this change's value. */
  apply: () => void;
  /** Show the value the control had before any save in this panel. */
  revert: () => void;
};

type ControlState = {
  latest: number;
  confirmedVersion: number;
  restoreConfirmed: () => void;
  latestFailed: boolean;
  /** The newest save when a text field was last edited: a draft newer than it. */
  editedAfter: number;
};

/**
 * Immediately saved settings controls (design principle 4, #964): a change shows
 * at once, and a failed save restores the value the server last accepted and says
 * what happened next to the control, so a switch never claims an unsaved value and
 * flipping it again retries instead of sending a second change.
 *
 * Each control keeps a version: only the newest save's failure restores it, and a
 * save that succeeds after a newer one failed shows what the server now holds.
 * Text fields call `edit(control)` as people type: a draft typed after a save
 * started is never replaced when that save fails or lands late (the failure is
 * still reported, and the draft saves when the field is left).
 *
 * `save(control, patch, change)` saves a settings patch; pass a function instead
 * of a patch to run another save with the same outcome callbacks. `change(control,
 * update)` is the short form for settings saved exactly as they are shown.
 */
export function useSettingSave({ settings, patchSettings, triggerSaveSettings }: SettingsForm) {
  const translate = useTranslations("Ui.Event.SettingsPage");
  const [failure, setFailure] = useState<{ control: string; message: string } | null>(null);
  const controls = useRef(new Map<string, ControlState>());
  const versions = useRef(0);

  const save = (
    control: string,
    patch: SettingsOverrides | ((outcome: SaveOutcome) => void),
    change: Change
  ) => {
    const version = ++versions.current;
    let state = controls.current.get(control);
    if (!state) {
      state = {
        latest: version,
        confirmedVersion: 0,
        restoreConfirmed: change.revert,
        latestFailed: false,
        editedAfter: 0,
      };
      controls.current.set(control, state);
    }
    state.latest = version;
    state.latestFailed = false;
    change.apply();
    setFailure((current) => (current?.control === control ? null : current));

    const hasNewerDraft = (s: ControlState) => s.editedAfter === s.latest;
    const outcome: SaveOutcome = {
      onSaved: () => {
        const s = controls.current.get(control);
        if (!s || version < s.confirmedVersion) return;
        s.confirmedVersion = version;
        s.restoreConfirmed = change.apply;
        // An older save landed after the newest one failed: show what is saved.
        if (s.latestFailed && !hasNewerDraft(s)) change.apply();
      },
      onFailed: (message) => {
        const s = controls.current.get(control);
        if (!s || s.latest !== version) return;
        s.latestFailed = true;
        if (!hasNewerDraft(s)) s.restoreConfirmed();
        setFailure({ control, message });
      },
    };
    if (typeof patch === "function") patch(outcome);
    else triggerSaveSettings(patch, outcome);
  };

  const change = (control: string, update: Partial<PlainSettings>) => {
    const keys = Object.keys(update) as (keyof PlainSettings)[];
    const previous = Object.fromEntries(keys.map((key) => [key, settings[key]]));
    save(control, update, {
      apply: () => patchSettings(update),
      revert: () => patchSettings(previous),
    });
  };

  /**
   * What to say next to `control` when its last save failed: the reason and that
   * the previous setting still applies. A control named `group:part` (one field of
   * a group of controls) reports under `group` too. Switches show it with
   * {@link SettingSaveError}; text fields pass it to `Field`'s `error`.
   */
  const failureFor = (control: string) =>
    failure && (failure.control === control || failure.control.startsWith(`${control}:`))
      ? `${failure.message} ${translate("previousSettingKept")}`
      : null;

  /** A text field's value changed: keep this draft if an earlier save fails. */
  const edit = (control: string) => {
    const state = controls.current.get(control);
    if (state) state.editedAfter = state.latest;
  };

  return { settings, save, change, edit, failureFor };
}

type SwitchSetting = {
  [K in keyof PlainSettings]: PlainSettings[K] extends boolean ? K : never;
}[keyof PlainSettings];

/** One on/off setting: it saves at once, and a failed save says so directly under it. */
export function SettingToggle({
  name,
  label,
  saver,
  t,
}: {
  name: SwitchSetting;
  label: string;
  saver: ReturnType<typeof useSettingSave>;
  t: ResolvedTheme;
}) {
  return (
    <>
      <Toggle
        label={label}
        value={saver.settings[name]}
        onChange={(value) => saver.change(name, { [name]: value })}
        theme={t}
      />
      <SettingSaveError message={saver.failureFor(name)} t={t} />
    </>
  );
}

/** A failed save's message, shown directly under the switch or choice it belongs to. */
export function SettingSaveError({
  message,
  t,
  style,
}: {
  message: string | null;
  t: ResolvedTheme;
  style?: React.CSSProperties;
}) {
  if (!message) return null;
  return (
    <InlineAlert
      theme={t}
      tone="error"
      style={{ marginTop: "-4px", marginBottom: "12px", ...style }}
    >
      {message}
    </InlineAlert>
  );
}
