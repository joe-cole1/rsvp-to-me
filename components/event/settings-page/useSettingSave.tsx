"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import type { ResolvedTheme } from "@/lib/theme";
import { InlineAlert } from "@/components/ui/Feedback";
import type { SaveOutcome, SettingsOverrides, TriggerSaveSettings } from "./types";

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
};

/**
 * Immediately saved settings controls (design principle 4, #964): a change shows
 * at once, and a failed save restores the value the server last accepted and says
 * what happened next to the control, so a switch never claims an unsaved value and
 * flipping it again retries instead of sending a second change.
 *
 * Each control keeps a version: only the newest save's failure restores it, and a
 * save that succeeds after a newer one failed shows what the server now holds.
 *
 * `save(control, patch, change)` saves a settings patch; pass a function instead
 * of a patch to run another save with the same outcome callbacks.
 */
export function useSettingSave(triggerSaveSettings: TriggerSaveSettings) {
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
      };
      controls.current.set(control, state);
    }
    state.latest = version;
    state.latestFailed = false;
    change.apply();
    setFailure((current) => (current?.control === control ? null : current));

    const outcome: SaveOutcome = {
      onSaved: () => {
        const s = controls.current.get(control);
        if (!s || version < s.confirmedVersion) return;
        s.confirmedVersion = version;
        s.restoreConfirmed = change.apply;
        // An older save landed after the newest one failed: show what is saved.
        if (s.latestFailed) change.apply();
      },
      onFailed: (message) => {
        const s = controls.current.get(control);
        if (!s || s.latest !== version) return;
        s.latestFailed = true;
        s.restoreConfirmed();
        setFailure({ control, message });
      },
    };
    if (typeof patch === "function") patch(outcome);
    else triggerSaveSettings(patch, outcome);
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

  return { save, failureFor };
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
