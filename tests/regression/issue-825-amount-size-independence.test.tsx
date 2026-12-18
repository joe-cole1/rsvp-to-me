// #825 (batch 11 of the #814 design review): hosts lost independent control of
// effect size. #811 had deliberately merged density and size into one Amount
// choice and removed the size slider.
//
// Root cause: the Amount action wrote BOTH stored fields (Less/Some → 1×,
// More → 2×), so choosing an Amount silently overwrote any size a host had
// picked, and nothing could set size on its own.
//
// Fix: Amount maps to density only (EFFECT_AMOUNTS), Size is its own control
// again (Small 3×, Medium 5×, Large 7×, plus a 1–10× slider), and each theme
// save sends the whole effect snapshot so neither choice can reset the other.

// @vitest-environment jsdom
import React, { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, within } from "@/tests/components/render";
import { ThemePanel, type ThemeDraft } from "@/components/event/settings-page/ThemePanel";
import {
  effectStateToFields,
  initialEffectState,
} from "@/components/event/settings-page/effect-state";
import type { EventInput } from "@/components/event/settings-page/types";
import { themeEditor } from "@/tests/components/helpers/settings";
import { EFFECT_AMOUNTS } from "@/lib/effects";
import { testTheme } from "@/tests/components/helpers/theme";

vi.mock("@/app/actions/event", () => ({ saveEventTheme: vi.fn() }));

/** What each autosave changed; a theme save always carries the whole effect. */
type Save = Partial<ThemeDraft>;

function Harness({ theme, saves }: { theme: EventInput["theme"]; saves: Save[] }) {
  const [effect, setEffect] = useState(() => initialEffectState(theme));
  const preview = (patch: Save) => {
    if (patch.effect) setEffect(patch.effect);
  };
  const change = (patch: Save) => {
    preview(patch);
    saves.push(patch);
  };
  return (
    <ThemePanel
      event={{ title: "Party", theme } as unknown as EventInput}
      themePresets={[]}
      editor={themeEditor({ fontId: null, effect }, { change, preview })}
      t={testTheme}
    />
  );
}

const LEGACY = {
  baseTheme: "DARK",
  gradientFrom: "#7c3aed",
  gradientTo: "#1e40af",
  accentColor: "#a855f7",
  coverImageUrl: null,
  effectId: "snow",
  effectDensity: "medium",
  effectSpeed: "medium",
  effectSize: 6,
} as EventInput["theme"];

function open(saves: Save[], theme = LEGACY) {
  const view = render(<Harness theme={theme} saves={saves} />);
  fireEvent.click(view.getByText("Effects"));
  return view;
}

const saved = (s: Save) => effectStateToFields(s.effect!);

describe("#825 Amount and Size are independent", () => {
  it("Amount steps are densities, never sizes", () => {
    expect(Object.values(EFFECT_AMOUNTS)).toEqual(["sparse", "medium", "dense"]);
  });

  it("changing Amount keeps an older event's 6× size", () => {
    const saves: Save[] = [];
    const { getByRole } = open(saves);
    fireEvent.click(getByRole("button", { name: "More" }));
    fireEvent.click(getByRole("button", { name: "Less" }));
    expect(saves.map(saved).map((f) => [f.effectDensity, f.effectSize])).toEqual([
      ["dense", 6],
      ["sparse", 6],
    ]);
  });

  it("changing Size keeps the Amount", () => {
    const saves: Save[] = [];
    const { getByRole } = open(saves, { ...LEGACY!, effectDensity: "dense" });
    const size = within(getByRole("group", { name: "Size" }));
    fireEvent.click(size.getByRole("button", { name: "Medium" }));
    expect(saved(saves[0])).toMatchObject({ effectDensity: "dense", effectSize: 5 });
  });

  it("a keyboard-only size change saves the exact value with the Amount unchanged", () => {
    const saves: Save[] = [];
    const { container } = open(saves, { ...LEGACY!, effectDensity: "sparse" });
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.change(slider, { target: { value: "6.5" } });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    fireEvent.blur(slider);
    expect(saves.map(saved)).toHaveLength(1);
    expect(saved(saves[0])).toMatchObject({ effectDensity: "sparse", effectSize: 6.5 });
  });

  it("loading an older event never rewrites its size", () => {
    expect(initialEffectState(LEGACY).effectSize).toBe(6);
    expect(initialEffectState({ ...LEGACY!, effectSize: null }).effectSize).toBe(1);
    const saves: Save[] = [];
    open(saves);
    expect(saves).toEqual([]);
  });
});
