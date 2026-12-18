"use client";

import { useTranslations } from "next-intl";

import { presetCategory, presetPresentation } from "@/lib/theme-preset-presentation";
import { sortBySeason } from "@/lib/seasonal-sort";
import { saveEventTheme } from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { PresetIcon } from "../PresetIcon";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  ACCENT_PRESETS,
  BASE_THEMES,
  getDefaultCardOpacity,
  resolveTheme,
  type BaseTheme,
  type ResolvedTheme,
  MIN_CARD_OPACITY,
} from "@/lib/theme";
import { FONT_OPTIONS } from "@/lib/fonts";
import { resolveEffectConfig } from "@/lib/effects";
import type { LibraryIconSummary } from "@/lib/effect-catalog-shared";
import type { DbThemePreset, EventInput, RunSave } from "./types";
import {
  effectStatesEqual,
  effectStateToFields,
  initialEffectState,
  type EffectEditorState,
} from "./effect-state";
import { EffectsPanel } from "./EffectsPanel";
import { Section } from "./ui";
import { Button } from "@/components/ui/Button";
import { Chip, ChoiceTile, CustomSwatch, Swatch } from "@/components/ui/Choice";
import { ColorInput, Input, Label, Range } from "@/components/ui/Field";

/** Everything a theme preset or a saved event theme decides. */
type ThemeLook = {
  base: BaseTheme;
  gradientFrom: string;
  gradientTo: string;
  accent: string;
  cardOpacity: number;
  fontId: string | null;
  effect: EffectEditorState;
};

export type ThemeDraft = ThemeLook & { presetId: string | null };

const savedLook = (theme: EventInput["theme"]): ThemeLook => ({
  base: theme?.baseTheme ?? "DARK",
  gradientFrom: theme?.gradientFrom ?? "#7c3aed",
  gradientTo: theme?.gradientTo ?? "#1e40af",
  accent: theme?.accentColor ?? "#a855f7",
  cardOpacity: theme?.cardOpacity ?? getDefaultCardOpacity(theme?.baseTheme),
  fontId: theme?.fontId ?? null,
  effect: initialEffectState(theme),
});

const presetLook = (p: DbThemePreset): ThemeLook => ({
  base: p.base,
  gradientFrom: p.gradientFrom,
  gradientTo: p.gradientTo,
  accent: p.accentColor,
  cardOpacity: p.cardOpacity ?? getDefaultCardOpacity(p.base),
  fontId: p.fontId ?? null,
  effect: initialEffectState(presetPresentation(p.presentation).effect),
});

const looksEqual = (a: ThemeLook, b: ThemeLook) =>
  a.base === b.base &&
  a.gradientFrom === b.gradientFrom &&
  a.gradientTo === b.gradientTo &&
  a.accent === b.accent &&
  a.cardOpacity === b.cardOpacity &&
  a.fontId === b.fontId &&
  effectStatesEqual(a.effect, b.effect);

const THEME_FILTERS = ["all", "seasonal", "occasion", "general", "light", "dark"] as const;

/**
 * The event's theme, its autosave and the editor's search. The page calls this, not the
 * panel: every section is drawn in this theme, and it outlives the panel.
 */
export function useThemeEditor(
  event: EventInput,
  initialLibraryIcons: LibraryIconSummary[],
  runSave: RunSave,
  setError: (message: string | null) => void
) {
  const translate = useTranslations("Ui.Event.SettingsPage");
  const { runWithCaptcha } = useCaptcha();
  // #825: one object for the whole theme, so each save sends all of it.
  const [draft, setDraft] = useState<ThemeDraft>(() => ({
    ...savedLook(event.theme),
    presetId: event.theme?.appliedPresetId ?? null,
  }));
  // Summaries for library icons this editor knows: the stored mixture, plus
  // anything picked from search results. Only these few labels reach the client.
  const [libraryIcons, setLibraryIcons] = useState<Record<string, LibraryIconSummary>>(() =>
    Object.fromEntries(initialLibraryIcons.map((icon) => [icon.id, icon]))
  );
  const rememberLibraryIcons = (icons: LibraryIconSummary[]) =>
    setLibraryIcons((known) => ({
      ...known,
      ...Object.fromEntries(icons.map((icon) => [icon.id, icon])),
    }));
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof THEME_FILTERS)[number]>("all");
  const [customizeOpen, setCustomizeOpen] = useState(false);

  // Saves run one at a time, in order. Only the newest one reports its outcome, and
  // only its failure puts back the last theme the server accepted.
  const confirmed = useRef(draft);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const saveVersion = useRef(0);
  const save = (next: ThemeDraft) => {
    const version = ++saveVersion.current;
    setError(null);
    runSave(() => {
      const job = saveQueue.current.then(async () => {
        try {
          await runWithCaptcha("event_theme", (token) =>
            saveEventTheme(
              event.id,
              next.base,
              next.gradientFrom,
              next.gradientTo,
              next.accent,
              next.presetId,
              next.cardOpacity,
              // Always the complete effect, so a color or font save can never
              // drop a custom mixture or an explicit movement.
              { fontId: next.fontId, ...effectStateToFields(next.effect) },
              token
            )
          );
          confirmed.current = next;
          return version === saveVersion.current ? true : null;
        } catch {
          if (version !== saveVersion.current) return null;
          setDraft(confirmed.current);
          setError(translate("failedSaveThemeSettings"));
          return false;
        }
      });
      saveQueue.current = job;
      return job;
    });
  };

  /** Shows a change without saving it, while a slider moves. */
  const preview = (patch: Partial<ThemeDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  /** Shows a change and saves the whole theme. */
  const change = (patch: Partial<ThemeDraft>) => {
    preview(patch);
    save({ ...draft, ...patch });
  };

  const { effect } = draft;
  const activeEffect = useMemo(
    () => resolveEffectConfig(effectStateToFields(effect), Object.values(libraryIcons)),
    [effect, libraryIcons]
  );

  return {
    draft,
    preview,
    change,
    resolved: resolveTheme(
      draft.base,
      draft.gradientFrom,
      draft.gradientTo,
      draft.accent,
      draft.cardOpacity,
      draft.fontId
    ),
    activeEffect,
    libraryIcons,
    rememberLibraryIcons,
    search,
    setSearch,
    filter,
    setFilter,
    customizeOpen,
    setCustomizeOpen,
  };
}

export function ThemePanel({
  event,
  themePresets,
  editor,
  t,
}: {
  event: EventInput;
  themePresets: DbThemePreset[];
  editor: Omit<ReturnType<typeof useThemeEditor>, "resolved" | "activeEffect">;
  t: ResolvedTheme;
}) {
  const { draft, preview, change, search, filter, customizeOpen } = editor;
  const shared = useTranslations("Ui.Event.shared");
  const translate = useTranslations("Ui.Event.ThemePanel");

  // Sub-tab within the Theme section; purely visual, so plain local state (no URL sync)
  const [activeTab, setActiveTab] = useState<"theme" | "effects" | "font">("theme");
  const { confirm, dialog } = useConfirm(t);
  // One baseline for hosts: the applied preset's current settings. Selecting a
  // tile, the customization check and Restore all use it, so a freshly applied
  // preset never counts as customized. The administrator's default/original
  // snapshots are admin-only reset points.
  const appliedPreset = themePresets.find((p) => p.id === draft.presetId) ?? null;
  const customized = !!appliedPreset && !looksEqual(draft, presetLook(appliedPreset));
  const applyPreset = async (p: DbThemePreset, mode: "apply" | "restore" = "apply") => {
    const confirmed =
      !customized ||
      (mode === "restore"
        ? await confirm({
            title: translate("restoreTitle", { name: p.name }),
            message: translate("restoreMessage"),
            confirmLabel: translate("restoreConfirm"),
            tone: "primary",
          })
        : await confirm({
            title: translate("replaceTitle"),
            message: translate("replaceMessage"),
            confirmLabel: translate("apply"),
            tone: "primary",
          }));
    if (confirmed) change({ ...presetLook(p), presetId: p.id });
  };
  const openingLook = savedLook(event.theme);

  const sortedPresets = useMemo(() => sortBySeason(themePresets), [themePresets]);
  const query = search.trim() && search.toLowerCase();
  const visiblePresets = sortedPresets.filter(
    (p) =>
      (filter === "all" ||
        (filter === "light" && (p.base === "SOFT" || p.base === "BOLD")) ||
        (filter === "dark" && p.base === "DARK") ||
        presetCategory(p) === filter) &&
      (!query || p.name.toLowerCase().includes(query) || p.emoji.includes(query))
  );
  const hint: React.CSSProperties = {
    fontSize: "13px",
    lineHeight: "19px",
    color: t.textSecondary,
    margin: "0 0 8px",
  };
  return (
    <Section title={translate("theme")} t={t}>
      {dialog}
      {/* Sub-tabs: color presets / animated effects / event-title font */}
      <div style={{ display: "flex", gap: "6px", marginBottom: "14px" }}>
        {(
          [
            { id: "theme", label: translate("theme2") },
            { id: "effects", label: translate("effects") },
            { id: "font", label: translate("font") },
          ] as const
        ).map((tab) => (
          <Chip
            key={tab.id}
            theme={t}
            selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{ flex: 1 }}
          >
            {tab.label}
          </Chip>
        ))}
      </div>

      {activeTab === "theme" && (
        <>
          {/* Search */}
          <div style={{ marginBottom: "10px" }}>
            <Input
              theme={t}
              type="text"
              aria-label={translate("searchThemes")}
              value={search}
              onChange={(e) => editor.setSearch(e.target.value)}
              placeholder={translate("searchThemes")}
            />
          </div>

          {/* Filter pills + reset */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              marginBottom: "8px",
            }}
          >
            {/* Scrolls sideways when it overflows; the padding keeps focus rings unclipped. */}
            <div
              style={{
                display: "flex",
                gap: "6px",
                flex: 1,
                minWidth: 0,
                overflowX: "auto",
                padding: "3px",
                margin: "-3px",
              }}
            >
              {THEME_FILTERS.map((f) => (
                <Chip key={f} theme={t} selected={filter === f} onClick={() => editor.setFilter(f)}>
                  {f === "occasion"
                    ? translate("occasions")
                    : f === "all"
                      ? translate("all")
                      : f === "seasonal"
                        ? translate("seasonal")
                        : f === "general"
                          ? translate("general")
                          : f === "light"
                            ? translate("light")
                            : translate("dark")}
                </Chip>
              ))}
            </div>
            {!looksEqual(draft, openingLook) && (
              <Button
                theme={t}
                variant="secondary"
                size="sm"
                onClick={() => change(openingLook)}
                style={{ flexShrink: 0 }}
              >
                {translate("reset")}
              </Button>
            )}
          </div>
          {customized && appliedPreset && (
            <Button
              theme={t}
              variant="secondary"
              fullWidth
              type="button"
              onClick={() => void applyPreset(appliedPreset, "restore")}
              style={{ marginBottom: "8px" }}
            >
              {translate("restorePreset", { name: appliedPreset.name })}
            </Button>
          )}

          {/* Preset grid: grows with the page, no scrolling box inside it */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))",
              gap: "8px",
              marginBottom: "14px",
            }}
          >
            {visiblePresets.map((p) => {
              const isActive =
                draft.base === p.base &&
                draft.gradientFrom === p.gradientFrom &&
                draft.gradientTo === p.gradientTo &&
                draft.accent === p.accentColor;
              return (
                <ChoiceTile
                  key={p.id}
                  theme={t}
                  selected={isActive}
                  onClick={() => void applyPreset(p)}
                  style={{ padding: 0, gap: 0, overflow: "hidden", alignItems: "stretch" }}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      position: "relative",
                      height: "36px",
                      background: `linear-gradient(135deg, ${p.gradientFrom}, ${p.gradientTo})`,
                    }}
                  >
                    <span
                      style={{ position: "absolute", top: "3px", left: "4px", fontSize: "12px" }}
                    >
                      <PresetIcon id={presetPresentation(p.presentation).tileIconId} size={18} />
                    </span>
                    <div
                      style={{
                        position: "absolute",
                        bottom: "3px",
                        right: "4px",
                        width: "8px",
                        height: "8px",
                        borderRadius: "50%",
                        background: p.accentColor,
                        border: "1px solid rgba(255,255,255,0.3)",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      padding: "5px 6px",
                      fontSize: "12px",
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {p.name}
                  </div>
                </ChoiceTile>
              );
            })}
            {visiblePresets.length === 0 && (
              <div
                style={{
                  gridColumn: "1 / -1",
                  textAlign: "center",
                  padding: "20px",
                  color: t.textSecondary,
                  fontSize: "13px",
                }}
              >
                {translate("noThemesMatch")}
              </div>
            )}
          </div>

          {/* Customize accordion */}
          <div
            style={{
              marginBottom: "12px",
              border: `1px solid ${t.inputBorder}`,
              borderRadius: "12px",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              aria-expanded={customizeOpen}
              onClick={() => editor.setCustomizeOpen((o) => !o)}
              className="rsvp-control rsvp-press"
              style={
                {
                  "--rsvp-focus": t.accent,
                  "--rsvp-hover": "rgba(127,127,127,0.08)",
                  width: "100%",
                  minHeight: "44px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 14px",
                  backgroundColor: t.inputBg,
                  border: "none",
                  cursor: "pointer",
                  color: t.textPrimary,
                  fontFamily: "inherit",
                  fontSize: "14px",
                  fontWeight: 600,
                } as React.CSSProperties
              }
            >
              <span>{translate("customizeColors")}</span>
              <ChevronDown
                size={16}
                aria-hidden="true"
                style={{
                  color: t.textSecondary,
                  transform: customizeOpen ? "rotate(180deg)" : "none",
                  transition: "transform 0.2s",
                }}
              />
            </button>

            {customizeOpen && (
              <div style={{ padding: "14px", borderTop: `1px solid ${t.inputBorder}` }}>
                {/* Style selector */}
                <div style={{ marginBottom: "14px" }}>
                  <Label theme={t}>{translate("style")}</Label>
                  <div style={{ display: "flex", gap: "8px" }}>
                    {BASE_THEMES.map((bt) => (
                      <ChoiceTile
                        key={bt.id}
                        theme={t}
                        selected={draft.base === bt.id}
                        onClick={() =>
                          change({
                            base: bt.id,
                            gradientFrom: bt.defaultGradientFrom,
                            gradientTo: bt.defaultGradientTo,
                            accent: bt.defaultAccent,
                          })
                        }
                        style={{ flex: 1, padding: 0, gap: 0, overflow: "hidden" }}
                      >
                        <div
                          aria-hidden="true"
                          style={{ height: "36px", width: "100%", background: bt.preview }}
                        />
                        <div style={{ padding: "6px 4px", fontSize: "12px", fontWeight: 600 }}>
                          {shared("baseThemes." + bt.id)}
                        </div>
                      </ChoiceTile>
                    ))}
                  </div>
                </div>

                {/* Background colors */}
                <div style={{ marginBottom: "14px" }}>
                  <Label theme={t}>{translate("backgroundColors")}</Label>
                  <div style={{ display: "flex", gap: "10px" }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ ...hint, margin: "0 0 6px" }}>{translate("start")}</div>
                      <ColorInput
                        theme={t}
                        label={`${translate("backgroundColors")}: ${translate("start")}`}
                        value={draft.gradientFrom}
                        onChange={(value) => change({ gradientFrom: value })}
                      />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ ...hint, margin: "0 0 6px" }}>{translate("end")}</div>
                      <ColorInput
                        theme={t}
                        label={`${translate("backgroundColors")}: ${translate("end")}`}
                        value={draft.gradientTo}
                        onChange={(value) => change({ gradientTo: value })}
                      />
                    </div>
                  </div>
                </div>

                {/* Accent color */}
                <Label theme={t}>{translate("accentColor")}</Label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  {ACCENT_PRESETS.map((p) => (
                    <Swatch
                      key={p.value}
                      theme={t}
                      color={p.value}
                      label={shared("accents." + p.name)}
                      selected={draft.accent === p.value}
                      onClick={() => change({ accent: p.value })}
                    />
                  ))}
                  <CustomSwatch
                    theme={t}
                    label={translate("accentColor")}
                    value={draft.accent}
                    selected={!ACCENT_PRESETS.some((p) => p.value === draft.accent)}
                    onChange={(value) => change({ accent: value })}
                  />
                </div>

                {/* Card opacity */}
                <div style={{ marginTop: "14px" }}>
                  <Label theme={t} htmlFor="theme-card-opacity">
                    {translate("cardOpacity")}
                  </Label>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <Range
                      theme={t}
                      id="theme-card-opacity"
                      min={MIN_CARD_OPACITY}
                      max={1}
                      step={0.05}
                      value={draft.cardOpacity}
                      onChange={(e) => preview({ cardOpacity: parseFloat(e.target.value) })}
                      onMouseUp={(e) => change({ cardOpacity: parseFloat(e.currentTarget.value) })}
                      onTouchEnd={(e) => change({ cardOpacity: parseFloat(e.currentTarget.value) })}
                    />
                    <span
                      style={{
                        fontSize: "13px",
                        fontWeight: 600,
                        color: t.textSecondary,
                        minWidth: "40px",
                        textAlign: "right",
                      }}
                    >
                      {Math.round(draft.cardOpacity * 100)}%
                    </span>
                  </div>
                  <div style={{ ...hint, margin: "4px 0 0" }}>
                    {draft.cardOpacity < 0.65
                      ? translate("veryFrostedBoldGradientShowsThrough")
                      : draft.cardOpacity > 0.92
                        ? translate("nearSolidCards")
                        : translate("balancedTransparency")}
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* ── Effect (animated background) ── */}
      {activeTab === "effects" && (
        <EffectsPanel
          eventId={event.id}
          t={t}
          effect={draft.effect}
          libraryIcons={editor.libraryIcons}
          onPreview={(next) => preview({ effect: next })}
          onCommit={(next, icons) => {
            if (icons?.length) editor.rememberLibraryIcons(icons);
            change({ effect: next });
          }}
        />
      )}

      {/* ── Event title font ── */}
      {activeTab === "font" && (
        <div style={{ marginBottom: "12px" }}>
          <Label theme={t}>{translate("eventTitleFont")}</Label>
          <p style={hint}>{translate("appliedOnlyMainEventTitleSome")}</p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))",
              gap: "8px",
            }}
          >
            <ChoiceTile
              theme={t}
              selected={draft.fontId === null}
              onClick={() => change({ fontId: null })}
            >
              {translate("themeDefault")}
            </ChoiceTile>
            {FONT_OPTIONS.map((f) => (
              <ChoiceTile
                key={f.id}
                theme={t}
                selected={draft.fontId === f.id}
                onClick={() => change({ fontId: f.id })}
                title={f.label}
                style={{ fontSize: "14px", fontFamily: `var(${f.cssVar}), ${f.fallback}` }}
              >
                <span
                  style={{
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    maxWidth: "100%",
                  }}
                >
                  {f.label}
                </span>
              </ChoiceTile>
            ))}
          </div>
          <div
            style={{
              marginTop: "8px",
              padding: "16px 12px",
              borderRadius: "10px",
              background: t.inputBg,
              border: `1px solid ${t.inputBorder}`,
              textAlign: "center",
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <h1
              style={{
                fontSize: "28px",
                fontWeight: 900,
                letterSpacing: "-0.02em",
                fontFamily: t.headingFont,
                color: t.heroText ?? t.textPrimary,
                textShadow: t.heroTextShadow,
                margin: 0,
                textAlign: "center",
                wordBreak: "break-word",
              }}
            >
              {event.title || translate("reInvited")}
            </h1>
          </div>
        </div>
      )}
    </Section>
  );
}
